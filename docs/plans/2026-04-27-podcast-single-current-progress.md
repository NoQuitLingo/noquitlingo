# Podcast Single Current Progress Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace podcast split progress (`resume_position_seconds` + `furthest_position_seconds`) with one authoritative current playback position while keeping completion state independent.

**Architecture:** Podcast progress becomes a single-row, single-position model keyed by `(user_id, episode_id)`. `position_seconds` is the only playback position used for resume, progress bars, continue cards, feed lists, favorites, downloads, normal playback, and intensive playback. `is_finished` remains a sticky boolean that can stay true even when `position_seconds` moves backward during replay.

**Tech Stack:** FastAPI, SQLAlchemy 2.0 async ORM, Alembic, Pydantic, React, Vite, Expo React Native, TanStack Query, Vitest, pytest, pnpm, uv.

---

## Product Contract

This plan intentionally breaks the previous internal contract. There are no external customers, so do not add backwards-compatible aliases unless a local build tool requires a short transitional step inside the same change.

New podcast progress semantics:

- `position_seconds` is the only saved playback position.
- `position_seconds` can move backward when the learner rewinds, replays, or restarts a completed episode.
- `progress_percent` is derived from `position_seconds / duration_seconds`.
- Podcast progress percentages should keep one decimal place on home/continue surfaces so `99.6%` does not render as a misleading `100%`.
- `is_finished` is independent from the progress bar and remains true after the episode has been completed once.
- A completed episode replayed from the beginning can show `is_finished=true` and a low progress bar, for example completed status with a 2-minute progress position.
- Continue playback starts from `position_seconds`.
- Study time remains session/delta based and must not derive from saved playback position.

Continue surface semantics:

- All continue-listening surfaces should select podcast items by recency and current position, not solely by `is_finished=false`. This includes `/api/content/continue`, `/api/podcast/recently-played`, web `RecentlyPlayed`, and mobile Podcast tab Continue Listening.
- Exclude podcast items whose `position_seconds` is effectively at the end (`>= duration_seconds - 3`) because there is no useful resume point.
- Include a completed item if `is_finished=true` but `position_seconds` is a mid-track replay position; the completed styling belongs to list/card presentation, not Continue eligibility.
- Keep the visual status available to clients through `is_finished`; clients may show a completed badge separately from the progress bar.

Completion semantics:

- Use one shared threshold: `PODCAST_END_EPSILON_SECONDS = 3`.
- Set `is_finished=true` when an end/final snapshot is received or when a valid position reaches `duration_seconds - PODCAST_END_EPSILON_SECONDS`.
- Resolve duration for completion checks in this order: request payload duration, existing `PodcastEpisodeProgress.duration_seconds`, then `PodcastEpisode.duration_seconds`.
- Do not clear `is_finished` just because a later sync reports a lower `position_seconds`.
- A future explicit reset can clear `is_finished`, but that is outside this plan.

Local persistence semantics:

- Backend and OpenAPI responses can break old field names.
- Client-local persisted data must be normalized because web IndexedDB, mobile Zustand persistence, and offline downloads may contain older episode objects.
- Local `isFinished` should remain sticky by OR-ing previous local completion with incoming completion state.
- Locally persisted `current_position` should be read only as a migration fallback and rewritten as `position_seconds` when saved again.

## Context Inventory

Backend authoritative model today:

- `app/models/content/podcast_orm.py::PodcastEpisodeProgress` stores `resume_position_seconds`, `furthest_position_seconds`, `duration_seconds`, `is_finished`, `last_mode`, device metadata, and timestamps.
- Its `progress_percent` property currently uses `furthest_position_seconds`.
- `app/services/content/podcast_progress_service.py` updates `resume_position_seconds = latest position` and `furthest_position_seconds = max(existing, latest position)`.
- `app/services/content/podcast_playback_state_service.py` also writes `UserEpisodeState`; when `UserEpisodeState.is_finished` is already true it preserves the greater `current_position_seconds`, which conflicts with the new product contract.
- `docs/playbooks/podcast-system-runtime.md` currently documents split progress and must be updated.

Backend read paths today:

- `app/services/content/podcast_feed_service.py::build_episode_progress_fields` returns `current_position`, `resume_position_seconds`, `furthest_position_seconds`, and `progress_percent` from furthest.
- `app/services/content/continue_items_service.py::_build_podcast_continue_item` filters `PodcastEpisodeProgress.is_finished=false` and computes progress percent from furthest.
- `app/api/routers/content_interfaces/content_player.py::_merge_podcast_user_state` puts split fields in player metadata.
- `app/api/routers/content_interfaces/podcast_session_routes.py` position APIs return split fields.
- `app/api/routers/content_interfaces/podcast_common.py` maps split fields into `EpisodeResponse`.
- `app/services/content/podcast_service.py`, `podcast_favorite_service.py`, and `podcast_playback_state_service.py` expose recently played, favorite, device, and cleanup behavior around the split model.

Web consumers today:

- `apps/web/src/utils/localProgress.ts` resolves server position from `resume_position_seconds` or `position_seconds`.
- `apps/web/src/views/podcast/podcastFeedProgressFilter.ts` calculates visual progress using `furthest_position_seconds` and server `progress_percent`.
- `apps/web/src/context/PodcastContext.tsx` normal podcast playback starts finished episodes from `0` instead of saved position.
- `apps/web/src/views/player/UnifiedPlayerView.tsx` merges positions with `Math.max`, preserving a high-water style behavior.
- `apps/web/src/views/player/podcastResumePosition.ts` also merges previous and incoming positions using max.
- Web tests currently assert split semantics in `localProgress.test.ts`, `podcastFeedProgressFilter.test.ts`, `podcastResumePosition.test.ts`, and `usePodcastSessionLifecycle.test.ts`.

Mobile consumers today:

- `packages/api/src/endpoints/podcast.ts` exposes `PodcastEpisode.current_position` but not the split fields in the TypeScript interface.
- `apps/mobile/src/services/AudioService.ts` resumes from `episode.current_position`, but it currently forces finished episodes to start at `0`; this must change under the new contract.
- `apps/mobile/src/components/podcast/PodcastDetailView.tsx` uses `item.current_position` for row progress and derives finished state from progress percent as well as `item.is_finished`.
- `apps/mobile/src/features/nav/queries.ts` and `NavScreen.tsx` read `progress_percent` from `/api/content/continue`.
- `apps/mobile/app/podcast/intensive.tsx` reads `data.metadata.current_position` from the unified player bundle.

Tests that encode the old split contract:

- `tests/test_podcast_episode_progress_service_unit.py`
- `tests/test_podcast_session_v2_service_unit.py`
- `tests/test_podcast_progress_scope_unit.py`
- `tests/test_podcast_feed_service_unit.py`
- `tests/test_podcast_session_routes_unit.py`
- `tests/test_content_player_router.py`
- `tests/test_podcast_favorite_service_unit.py`
- `apps/web/src/utils/localProgress.test.ts`
- `apps/web/src/views/podcast/podcastFeedProgressFilter.test.ts`
- `apps/web/src/views/player/podcastResumePosition.test.ts`
- `apps/mobile/src/services/AudioService.test.ts`

Existing design docs to supersede:

- `docs/plans/2026-04-26-podcast-progress-authority-design.md`
- `docs/plans/2026-04-26-podcast-progress-authority-implementation.md`

## Target Data Model

`PodcastEpisodeProgress` should be the only podcast progress authority.

Target columns:

- `id`
- `user_id`
- `episode_id`
- `position_seconds`
- `duration_seconds`
- `is_finished`
- `last_mode`
- `device_id`
- `device_type`
- `last_synced_at`
- `playback_rate`
- `created_at`
- `updated_at`

Target ORM behavior:

- `progress_percent` uses `position_seconds`.
- `progress_percent` should return a float percentage rounded to one decimal place for podcast responses; use `float | None` in Pydantic/OpenAPI types, not `int | None`.
- `current_position_seconds` property can either be removed or return `position_seconds` if internal code still benefits from the name during the same change.
- Remove `resume_position_seconds` and `furthest_position_seconds` from the ORM.

`UserEpisodeState` should be removed as a podcast progress store.

- Move `list_devices` to query `PodcastEpisodeProgress.device_id`, `device_type`, and `last_synced_at`.
- Remove `UserEpisodeState` writes from `PodcastPlaybackStateService.update_episode_state`.
- Remove cleanup of `user_episode_states` from podcast cleanup code and tests.
- Drop the `user_episode_states` table in Alembic if no non-podcast code depends on it.

Migration policy:

- Rename or recreate `podcast_episode_progress.resume_position_seconds` as `position_seconds`.
- Drop `podcast_episode_progress.furthest_position_seconds`.
- Preserve `is_finished` as-is.
- Preserve `duration_seconds`, `last_mode`, device metadata, and timestamps.
- Delete any podcast rows from `content_progress_cursors`; podcast progress must not re-enter that table.
- Drop `user_episode_states` after its useful data has been represented in `podcast_episode_progress`.

## Target API Contract

Breaking response shape is allowed.

Use these fields for podcast progress responses:

- `position_seconds`
- `progress_percent`
- `is_finished`

`progress_percent` is a float for podcast responses. Home/continue UI should render one decimal place and should not round `99.6` to `100` unless the current position is actually within the 3-second completion threshold. Reading/audiobook progress contracts do not need to change.

Remove these fields from podcast API models and callers:

- `current_position`
- `resume_position_seconds`
- `furthest_position_seconds`
- `last_position_seconds` where it duplicates `position_seconds`

Endpoint-specific contract:

- `GET /api/podcast/feed/{feed_id}` episode rows return `position_seconds`, `progress_percent`, and `is_finished`.
- `POST /api/podcast/episodes/batch` returns the same episode shape.
- `GET /api/podcast/favorites` returns episode rows with the same episode progress fields and no duplicate last-position field.
- `GET /api/podcast/recently-played` returns item-level `position_seconds` only if needed; prefer putting progress on `episode` to keep one shape.
- `GET /api/podcast/episode/{episode_id}/position` returns `position_seconds`, `progress_percent`, and `is_finished`.
- `POST /api/podcast/episode/{episode_id}/position/sync` accepts `position_seconds` and returns `position_seconds`; update all web/shared/mobile API clients that currently send `position`.
- `POST /api/podcast/episode/{episode_id}/position/resolve` returns the same response shape.
- `GET /api/content/player/podcast/{episode_id}` metadata uses `position_seconds`, `progress_percent`, and `is_finished`.
- `GET /api/content/continue` podcast item uses `position_seconds`, `progress_percent`, and `is_finished`.
- Continue eligibility uses `position_seconds < duration_seconds - 3`, not `progress_percent < 100` and not `is_finished=false`.
- `GET /api/podcast/recently-played` uses the same useful-resume predicate as Continue and should return `episode.position_seconds` instead of item-level `last_position_seconds` unless a caller-specific duplicate is still required.

Session v2 payloads already use `position_seconds`; keep that shape.

## Implementation Tasks

### Task 1: Lock New Progress Semantics In Backend Unit Tests

**Files:**

- Modify: `tests/test_podcast_episode_progress_service_unit.py`
- Modify: `tests/test_podcast_progress_scope_unit.py`
- Modify: `tests/test_podcast_session_v2_service_unit.py`

**Step 1: Replace split-progress tests with single-position tests**

Change `test_progress_resume_can_decrease_but_furthest_does_not` into a test that proves lower positions update the only position and lower the displayed percent.

Expected behavior:

```python
first = await podcast_progress_service.upsert_progress(... position_seconds=850, duration_seconds=1000)
assert first.position_seconds == pytest.approx(850)
assert first.progress_percent == 85

second = await podcast_progress_service.upsert_progress(... position_seconds=80, duration_seconds=1000)
assert second.position_seconds == pytest.approx(80)
assert second.progress_percent == 8
assert second.is_finished is False
```

Add a completion test:

```python
finished = await podcast_progress_service.upsert_progress(... position_seconds=1000, is_finished=True)
rewound = await podcast_progress_service.upsert_progress(... position_seconds=120, is_finished=False)
assert rewound.position_seconds == pytest.approx(120)
assert rewound.progress_percent == 12
assert rewound.is_finished is True
```

**Step 2: Update continue/feed scope tests**

Replace `test_podcast_continue_uses_resume_but_progress_uses_furthest` with a test that asserts:

- Continue `position_seconds == 80`.
- Continue `progress_percent == 8`.
- Feed episode `position_seconds == 80`.
- Feed episode `progress_percent == 8`.
- No `resume_position_seconds` or `furthest_position_seconds` keys are present.

Add a test that a completed episode with a mid-track replay position can be selected for Continue:

```python
progress.position_seconds = 120
progress.duration_seconds = 1000
progress.is_finished = True
items = await continue_items_service.build_continue_items(db_session, user_id)
assert any(item["content_id"] == str(episode.id) for item in items)
```

**Step 3: Run tests and verify they fail for the right reason**

Run: `uv run pytest tests/test_podcast_episode_progress_service_unit.py tests/test_podcast_progress_scope_unit.py tests/test_podcast_session_v2_service_unit.py -v`

Expected: FAIL because ORM/service still expose split fields and furthest-based progress.

### Task 2: Change Database Model And Migration

**Files:**

- Modify: `app/models/content/podcast_orm.py`
- Create: `alembic/versions/<new_revision>_podcast_single_current_progress.py`
- Modify: `tests/test_podcast_schema_v2_unit.py`

**Step 1: Write/adjust schema tests**

Update schema tests to assert:

- `podcast_episode_progress` has `position_seconds`.
- `podcast_episode_progress` does not have `resume_position_seconds`.
- `podcast_episode_progress` does not have `furthest_position_seconds`.
- `UserEpisodeState` is removed from ORM exports if dropping the table.

Run: `uv run pytest tests/test_podcast_schema_v2_unit.py -v`

Expected: FAIL until model/migration are updated.

**Step 2: Update ORM**

In `PodcastEpisodeProgress`:

- Replace `resume_position_seconds` with `position_seconds`.
- Delete `furthest_position_seconds`.
- Rewrite docstring to describe single current position plus sticky completion.
- Rewrite `progress_percent` to use `position_seconds`.

Remove `UserEpisodeState` class and `PodcastEpisode.user_states` relationship if no other code still needs the table after later tasks.

**Step 3: Add Alembic migration**

Migration should:

- Add/rename `position_seconds` from `resume_position_seconds`.
- Drop `furthest_position_seconds`.
- Drop `user_episode_states` after data is no longer needed.
- Delete podcast rows from `content_progress_cursors`.
- Keep downgrade simple because this is an internal breaking migration; downgrade may recreate columns with `furthest_position_seconds = position_seconds` if needed.

**Step 4: Run schema tests**

Run: `uv run pytest tests/test_podcast_schema_v2_unit.py -v`

Expected: PASS.

### Task 3: Simplify Backend Progress Service

**Files:**

- Modify: `app/services/content/podcast_progress_service.py`
- Modify: `tests/test_podcast_episode_progress_service_unit.py`

**Step 1: Implement single-position upsert**

Change `PodcastProgressSnapshot` to include:

- `position_seconds`
- `duration_seconds`
- `progress_percent`
- `is_finished`
- `last_mode`

Add a shared constant in this service or a nearby podcast progress module:

```python
PODCAST_END_EPSILON_SECONDS = 3.0
```

Change `upsert_progress` to:

- Set `progress.position_seconds = position` on every accepted update.
- Never calculate or store furthest position.
- Update duration when valid; keep existing max-duration behavior if duration is partial or unreliable.
- Set `is_finished = existing.is_finished or is_finished or effective_completion(position, duration)`.
- Define effective completion as `duration > 0 and position >= duration - PODCAST_END_EPSILON_SECONDS`.
- Calculate `progress_percent` from `position_seconds` with enough precision for one-decimal UI display.

**Step 2: Run focused service tests**

Run: `uv run pytest tests/test_podcast_episode_progress_service_unit.py -v`

Expected: PASS.

### Task 4: Remove Legacy UserEpisodeState From Write And Device Paths

**Files:**

- Modify: `app/services/content/podcast_playback_state_service.py`
- Modify: `app/services/content/podcast_service.py`
- Modify: `tests/test_podcast_sync.py`
- Modify: `tests/test_podcast_playback_state_service_unit.py`
- Modify: `tests/test_podcast_progress_scope_unit.py`

**Step 1: Update conflict behavior tests**

Rewrite stale-device tests to use `PodcastEpisodeProgress.last_synced_at`, not `UserEpisodeState.last_synced_at`.

Expected conflict behavior:

- If device sync timestamp is older than the progress row timestamp, reject and return current server state.
- If device sync timestamp is newer, accept and write `position_seconds`, even if it is lower.

**Step 2: Simplify `update_episode_state`**

Remove the `pg_insert(UserEpisodeState)` block.

Load the existing `PodcastEpisodeProgress` row for stale-device checks.

Call `podcast_progress_service.upsert_progress` directly with the accepted position.

**Step 3: Move `list_devices`**

Query `PodcastEpisodeProgress` grouped by `device_id` and `device_type`.

**Step 4: Update cleanup**

Remove `removed_user_episode_states` from cleanup return payloads and tests.

Run: `uv run pytest tests/test_podcast_sync.py tests/test_podcast_playback_state_service_unit.py tests/test_podcast_progress_scope_unit.py -v`

Expected: PASS.

### Task 5: Update Backend API Schemas And Routes

**Files:**

- Modify: `app/models/content/podcast_schemas.py`
- Modify: `app/api/routers/content_interfaces/podcast_session_routes.py`
- Modify: `app/api/routers/content_interfaces/podcast_common.py`
- Modify: `tests/test_podcast_session_routes_unit.py`
- Modify: `tests/test_podcast_common_unit.py`

**Step 1: Update Pydantic models**

Change `PositionSyncRequest.position` to `position_seconds`.

Change `PositionSyncResponse` to expose:

```python
success: bool
position_seconds: float
is_finished: bool
server_timestamp: float
conflict_resolved: bool
message: Optional[str]
progress_percent: Optional[float]
```

Change `EpisodeResponse` to expose:

```python
position_seconds: float = 0.0
progress_percent: Optional[float] = None
is_finished: bool = False
```

Remove `current_position`, `resume_position_seconds`, and `furthest_position_seconds`.

**Step 2: Update route helpers**

Replace `_resume_position`, `_furthest_position`, and `_progress_percent` with helpers based on `position_seconds`.

Ensure `get_episode_position`, `sync_position`, and `resolve_position` use the new request and response field names.

**Step 3: Update episode response mapper**

`build_episode_response` should read `ep["position_seconds"]`, `ep["progress_percent"]`, and `ep["is_finished"]`.

**Step 4: Run route tests**

Run: `uv run pytest tests/test_podcast_session_routes_unit.py tests/test_podcast_common_unit.py -v`

Expected: PASS.

**Step 5: Verify sync payload rename across clients**

Search for `position:` payloads sent to `/position/sync` or `/position/resolve` and replace them with `position_seconds`.

Expected affected files:

- `apps/web/src/api/podcast.ts`
- `packages/api/src/endpoints/podcast.ts`
- `packages/api/src/endpoints/podcast.test.ts`
- Mobile call sites that use `podcastApi.syncPosition` indirectly through the shared client

### Task 6: Update Backend Read Paths

**Files:**

- Modify: `app/services/content/podcast_feed_service.py`
- Modify: `app/services/content/continue_items_service.py`
- Modify: `app/api/routers/content_interfaces/content_player.py`
- Modify: `app/services/content/podcast_favorite_service.py`
- Modify: `app/services/content/podcast_service.py`
- Modify: `tests/test_podcast_feed_service_unit.py`
- Modify: `tests/test_content_player_router.py`
- Modify: `tests/test_podcast_favorite_service_unit.py`
- Modify: `tests/test_podcast_progress_scope_unit.py`

**Step 1: Update feed progress fields**

`build_episode_progress_fields` should return only:

```python
position = float(progress.position_seconds or 0.0) if progress else 0.0
progress_percent = calculate_progress_percent(position, duration_base)
return {
    "position_seconds": position,
    "progress_percent": progress_percent,
    "is_finished": bool(progress.is_finished) if progress else False,
}
```

`calculate_progress_percent` should return `round(percent, 1)` as a float. Keep progress-bar widths clamped in UI, but do not use rounded percentages to infer completion.

**Step 2: Update Continue query**

Remove `PodcastEpisodeProgress.is_finished.is_(False)` as the primary filter.

Select candidates by recency, then skip rows whose current position has no useful resume point:

- `position_seconds <= 1` can be skipped unless product wants zero-start replays on the home page.
- `duration > 0 and position_seconds >= duration - PODCAST_END_EPSILON_SECONDS` should be skipped.
- Do not skip an item only because `is_finished=true`; a finished episode replayed to a mid-track position should appear in Continue until it reaches the end threshold again.

Compute `progress_percent` from `position_seconds`, preserving one decimal place for podcast continue cards.

Include `is_finished` in the returned podcast continue item.

**Step 2.5: Update recently played with the same predicate**

`PodcastPlaybackStateService.get_recently_played` should no longer filter `PodcastEpisodeProgress.is_finished == False`.

Use the same useful-resume predicate as Continue:

- Skip rows with `position_seconds <= 1` unless product later wants zero-start replays.
- Skip rows with `duration > 0 and position_seconds >= duration - PODCAST_END_EPSILON_SECONDS`.
- Include rows with `is_finished=true` when `position_seconds` is mid-track.

Return progress on the nested episode shape as `position_seconds`, `progress_percent`, and `is_finished`; avoid `last_position_seconds` unless a caller still demonstrably needs the duplicate.

**Step 3: Update unified player metadata**

`_merge_podcast_user_state` should set:

```python
metadata["position_seconds"] = position
metadata["progress_percent"] = progress_percent
metadata["is_finished"] = progress.is_finished
```

Do not set `current_position`, `resume_position_seconds`, or `furthest_position_seconds`.

**Step 4: Update favorites/recently played**

Remove `last_position_seconds` unless a caller truly needs an item-level duplicate. Prefer `episode.position_seconds`.

Recently played can include completed replay rows if `position_seconds` is mid-track; use the same useful-resume predicate as Continue if the surface is intended as a resume list.

**Step 5: Run backend read-path tests**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py tests/test_content_player_router.py tests/test_podcast_favorite_service_unit.py tests/test_podcast_progress_scope_unit.py -v`

Expected: PASS.

### Task 7: Regenerate API Types

**Files:**

- Modify: `packages/api/src/schema.d.ts`
- Modify: `apps/web/src/types/schema.d.ts`

**Step 1: Generate types**

Run: `pnpm turbo gen:types`

Expected: OpenAPI-generated TypeScript schemas no longer contain podcast `resume_position_seconds` or `furthest_position_seconds` response fields.

**Step 2: Update shared API client**

Modify `packages/api/src/endpoints/podcast.ts`:

- `PodcastEpisode` uses `position_seconds`.
- `PodcastPlayerBundle.metadata` uses `position_seconds`.
- `syncPosition` sends `position_seconds`.
- Favorites/recently played types use the new shape.

Run: `pnpm --filter @lumoralingo/api test` if that package has a test script; otherwise run the package tests that currently cover `packages/api/src/endpoints/podcast.test.ts` through the workspace test command used by the repo.

### Task 8: Update Web Podcast Code

**Files:**

- Modify: `apps/web/src/utils/localProgress.ts`
- Modify: `apps/web/src/views/podcast/podcastFeedProgressFilter.ts`
- Modify: `apps/web/src/api/podcast.ts`
- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify: `apps/web/src/views/player/UnifiedPlayerView.tsx`
- Modify: `apps/web/src/views/player/podcastResumePosition.ts` or delete it
- Modify: `apps/web/src/views/player/usePodcastSessionLifecycle.ts`
- Modify: `apps/web/src/views/NavDashboard.tsx`
- Modify: `apps/web/src/views/navDashboard/coverCard.tsx`
- Modify: `apps/web/src/components/podcast/RecentlyPlayed.tsx`
- Modify: `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastPlaylistDetailView.tsx`
- Modify tests under matching web paths

**Step 1: Update web tests first**

`localProgress.test.ts` should assert server `position_seconds` is used, with no resume/furthest fields.

`podcastFeedProgressFilter.test.ts` should assert:

- Position and progress percent are based on `position_seconds`.
- `is_finished=true` remains true when `position_seconds` is low.
- No high-water max behavior is used.
- One-decimal progress display can represent values like `99.6` without rounding to `100` on Continue/home surfaces.

`podcastResumePosition.test.ts` should be removed or rewritten to assert incoming server current position replaces old max behavior. If no helper remains useful, delete both helper and test.

`usePodcastSessionLifecycle.test.ts` should use metadata `position_seconds`.

Run targeted tests and verify failures before implementation:

`pnpm --filter @lumoralingo/web exec vitest run src/utils/localProgress.test.ts src/views/podcast/podcastFeedProgressFilter.test.ts src/views/player/podcastResumePosition.test.ts src/views/player/usePodcastSessionLifecycle.test.ts`

**Step 2: Update local progress resolution**

`resolveLatestPositionFromSources` should read `server.position_seconds` only.

Online server progress remains authoritative over local IndexedDB.

When saving local progress, preserve sticky completion locally:

- If an existing local row has `isFinished=true`, a later save with `isFinished=false` must keep `true`.
- Read legacy local `current_position` only as a fallback during normalization, then write `position_seconds`/`position` in the current local record shape.

**Step 3: Update feed/list progress UI**

Replace `current_position`, `resume_position_seconds`, and `furthest_position_seconds` with `position_seconds`.

Do not derive finished state from `progressPercent >= 99` alone when `is_finished` is explicitly available; use `is_finished` as authority. For the currently playing item, only use `currentTime >= duration - PODCAST_END_EPSILON_SECONDS` as temporary UI completion before the server state arrives.

Render home/continue podcast progress with one decimal place when the backend returns a podcast float percentage.

Update web `RecentlyPlayed` to use `episode.position_seconds` and the same `duration - 3` useful-resume predicate, not `last_position_seconds` or `remaining > 10`.

**Step 4: Update normal playback resume**

In `PodcastContext.playEpisode`, do not force finished episodes to start from `0` when a saved `position_seconds` exists. Start from the saved position unless caller explicitly passes `0`.

**Step 5: Update intensive player resume**

In `UnifiedPlayerView`, remove `Math.max(serverPosition, latest.position)` and use the authoritative latest `position_seconds`.

Delete or rewrite `mergePodcastResumePosition` because max-merge is now incorrect.

In `usePodcastSessionLifecycle`, read `bundle.metadata.position_seconds`.

**Step 5.5: Update web API payloads**

`apps/web/src/api/podcast.ts::syncPosition` should send `position_seconds`, not `position`. Keep external function argument names minimal if useful, but the HTTP payload must match `PositionSyncRequest.position_seconds`.

**Step 6: Run web tests**

Run: `pnpm --filter @lumoralingo/web test`

Expected: PASS.

### Task 9: Update Mobile Podcast Code

**Files:**

- Modify: `apps/mobile/src/services/AudioService.ts`
- Modify: `apps/mobile/src/services/AudioService.test.ts`
- Modify: `apps/mobile/src/components/podcast/PodcastDetailView.tsx`
- Modify: `apps/mobile/src/features/nav/queries.ts`
- Modify: `apps/mobile/src/features/nav/screens/NavScreen.tsx`
- Modify: `apps/mobile/src/components/nav/NavCards.tsx`
- Modify: `apps/mobile/app/podcast/intensive.tsx`
- Modify: `apps/mobile/app/(tabs)/podcast.tsx`
- Modify: `apps/mobile/app/podcast/player.tsx`
- Modify: any affected mobile podcast tests

**Step 1: Update mobile tests first**

Add or modify `AudioService.test.ts` to assert a finished episode with `position_seconds=120` resumes from `120`, not `0`.

Expected failing test:

```typescript
const playPromise = audioService.playEpisode({
  id: 42,
  title: "Completed replay",
  audio_url: "https://example.com/replay.mp3",
  duration_seconds: 1000,
  position_seconds: 120,
  is_finished: true,
} as any);

await vi.runOnlyPendingTimersAsync();
await playPromise;

expect(player.seekTo).toHaveBeenCalledWith(120);
```

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/services/AudioService.test.ts`

Expected: FAIL until `AudioService` reads `position_seconds` and stops zeroing finished episodes.

**Step 2: Update playback start**

`AudioService.playEpisode` should use:

- Explicit `startPosition` when provided, including `0`.
- Otherwise `episode.position_seconds`.
- It should not use `episode.is_finished` to force start position to `0`.

**Step 3: Update UI consumers**

Replace mobile `current_position` reads with `position_seconds`.

Use `is_finished` for completed status.

Use `progress_percent` or local computed `position_seconds / duration` for progress bars, but do not infer completed status solely from low/high progress if `is_finished` is present. For active playback only, use `position >= duration - PODCAST_END_EPSILON_SECONDS` as temporary UI completion.

Mobile home Continue cards should display one decimal place for podcast progress; remove `Math.round(record.progress_percent)` from `NavScreen` and make `CoverCard` accept a number that may include one decimal.

Mobile Podcast tab Continue Listening should use `episode.position_seconds` and the shared `duration - 3` useful-resume predicate, not `last_position_seconds` or `remaining > 10`.

Normalize persisted/offline episode objects that still have `current_position` by treating it as a fallback for `position_seconds` during playback bootstrap.

**Step 4: Update intensive player**

Read `data.metadata.position_seconds` instead of `current_position`.

**Step 5: Run mobile tests**

Run: `pnpm --filter @lumoralingo/mobile test`

Expected: PASS.

### Task 10: Update Documentation And Agent Memory

**Files:**

- Modify: `docs/playbooks/podcast-system-runtime.md`
- Modify: `docs/podcast-system.md`
- Modify: `AGENTS.md`

**Step 1: Replace split-progress memory**

Update the podcast progress authority contract to say:

- `podcast_episode_progress.position_seconds` is the only saved playback position.
- `position_seconds` controls resume and visible progress bars and may move backward.
- `is_finished` is independent and sticky after completion.
- Do not reintroduce furthest/high-water progress fields unless a new product requirement explicitly asks for that separate concept.
- Podcast study-time stats remain based on session deltas, not playback position.

**Step 2: Update old docs**

In `docs/podcast-system.md`, remove `UserEpisodeState` as the main data model if Task 4 drops it.

**Step 3: Mark older plan superseded**

Add a short note near the top of the older `2026-04-26` podcast progress docs stating that this plan supersedes the split-progress design.

### Task 11: Full Verification

**Files:**

- No direct edits unless verification reveals failures.

**Step 1: Backend tests**

Run: `uv run pytest tests -v`

Expected: PASS.

**Step 2: Web tests**

Run: `pnpm --filter @lumoralingo/web test`

Expected: PASS.

**Step 3: Mobile tests**

Run: `pnpm --filter @lumoralingo/mobile test`

Expected: PASS.

**Step 4: Type generation and route/style guardrails**

Run: `pnpm turbo gen:types`

Run: `pnpm --filter @lumoralingo/mobile run lint:routes`

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

Expected: PASS.

**Step 5: Manual verification checklist**

Use a dev account and one podcast episode with a known duration.

Verify these scenarios:

- Listen to 29%, pause, and confirm home card shows 29% and resumes from 29%.
- Rewind to 2min, pause, and confirm home card shows the 2min percent and resumes from 2min.
- Finish the episode, confirm it shows completed.
- Reopen or replay from 2min, pause, and confirm it still shows completed while progress bar is at 2min.
- Move to `duration - 4s`, pause, and confirm Continue still shows the episode.
- Move to `duration - 3s` or later, pause/end, and confirm Continue no longer recalls the episode.
- Use a position that computes to `99.x%`, such as `99.6%`, and confirm home/continue displays one decimal rather than rounded `100%` unless it is within the 3-second end threshold.
- Confirm the same completed-replay behavior in `/api/podcast/recently-played`, web `RecentlyPlayed`, and mobile Podcast tab Continue Listening.
- Confirm locally cached/offline episodes with old `current_position` data still start from the intended position once, then normalize to `position_seconds` on the next save.
- Confirm study-time stats still increase only from session deltas.

## Risk Notes

- Existing local data with polluted resume positions cannot be automatically distinguished from intentional rewinds after removing furthest. If a local dev database has bad positions from the old mobile bug, fix those rows manually or reset podcast progress for that test account.
- Removing `UserEpisodeState` is a breaking internal simplification. If Alembic downgrade support is required for local workflows, recreate the table in downgrade with `current_position_seconds = podcast_episode_progress.position_seconds`.
- `is_finished` and progress bar will intentionally diverge after replay. UI must not treat a low progress bar as unfinished if `is_finished=true`.
- `progress_percent >= 99` should not be the only source of completion status in UI; the backend should send `is_finished` explicitly.
- Continue recall must use the 3-second end threshold, not rounded percentages, to avoid hiding or showing items incorrectly near the end.
- Session v2 updates do not currently send duration, so backend completion checks must fall back to stored progress duration and episode duration.
- Web normal playback can call session ingest and position sync close together; stale-device checks must not drop same-client updates that carry useful duration or position data.
- Backend API compatibility fields can be removed, but local client persistence needs lightweight normalization for old `current_position` records.

## Done Criteria

- No code path reads or writes `furthest_position_seconds`.
- No podcast API response exposes `resume_position_seconds` or `furthest_position_seconds`.
- No podcast UI derives visible progress from a high-water mark.
- Finished episodes can have low `position_seconds` after replay without losing completed status.
- Finished episodes replayed to a mid-track position reappear in all continue-listening surfaces until playback reaches `duration_seconds - 3`.
- Home/continue progress can display one decimal place for podcast progress near the end.
- Podcast API/OpenAPI/client types use `position_seconds` and `progress_percent: float | null`; sync/resolve request payloads no longer send `position`.
- Local/offline clients normalize legacy `current_position` data without keeping backend compatibility aliases.
- Backend, web, and mobile tests pass with the new single-position semantics.
