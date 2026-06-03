# Podcast Play Queue Playlist Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a protected default `Play Queue` podcast playlist and persistent playlist playback context so Web and Mobile can queue podcasts, autoplay playlist episodes, and show the correct Continue Learning signal on `/nav`.

**Architecture:** Keep playlist contents in existing server-backed playlist tables, auto-create one protected default playlist per user, and add a small per-user podcast playback context table. Direct episode play appends or moves the clicked episode to the end of `Play Queue`, trims old front items when the queue is too large, and starts playback from that item. Web reuses its existing queue-capable `PodcastContext`; Mobile adds matching queue support to `AudioService`; both clients pass playback context through v2 session start and render `/nav` Continue cards from backend metadata.

**Tech Stack:** FastAPI, SQLAlchemy 2.0 async ORM, Alembic, Pydantic, pytest, React/Vite/Vitest, Expo React Native, expo-audio, Zustand, React Query.

---

## Relevant Skills

- User explicitly requested implementation without TDD for the direct-play queue adjustment; use focused verification after changes.
- @native-data-fetching for playlist/session API contract updates.
- @vercel-react-native-skills for Mobile queue playback and native UI behavior.
- @verification-before-completion before reporting completion.

## Ground Rules

- Direct-play queue adjustment may be implemented without TDD per user request.
- Direct-play episodes should be added or moved to the end of `Play Queue`.
- `Play Queue` should be capped and trimmed from the front when it exceeds the cap.
- Do not clear user-created playlists or legacy imported playlist data.
- Do not commit unless the user explicitly asks for a commit.
- Keep changes minimal; avoid adding a generic queue subsystem beyond podcast playlist playback.

## Task 1: Backend Default Playlist Contract

**Files:**

- Modify: `app/services/content/podcast/podcast_playlist_service.py`
- Modify: `app/models/content/podcast_schemas.py`
- Test: `tests/test_podcast_playlist_service_unit.py`

**Step 1: Write the failing tests**

Add tests for these behaviors:

```python
async def test_list_playlists_creates_default_play_queue_first(db_session, user_id):
    playlists = await podcast_playlist_service.list_playlists(db_session, user_id)

    assert playlists[0]["name"] == "Play Queue"
    assert playlists[0]["is_default"] is True
    assert playlists[0]["items"] == []


async def test_default_playlist_cannot_be_renamed_or_deleted(db_session, user_id):
    default_playlist = (await podcast_playlist_service.list_playlists(db_session, user_id))[0]

    with pytest.raises(ValueError, match="default playlist"):
        await podcast_playlist_service.rename_playlist(
            db_session,
            user_id,
            default_playlist["id"],
            "Other name",
        )

    with pytest.raises(ValueError, match="default playlist"):
        await podcast_playlist_service.delete_playlist(
            db_session,
            user_id,
            default_playlist["id"],
        )
```

If existing playlist tests use different fixtures, adapt the fixture names only; keep the behavior assertions.

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_podcast_playlist_service_unit.py -v`

Expected: FAIL because the default playlist is missing and rename/delete allow any playlist.

**Step 3: Implement minimal backend default playlist support**

In `podcast_playlist_service.py`, add deterministic default playlist helpers:

```python
import hashlib

DEFAULT_PLAYLIST_NAME = "Play Queue"

def _default_playlist_id(self, user_id: str) -> str:
    digest = hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:32]
    return f"pl_default_queue_{digest}"

def _is_default_playlist_id(self, user_id: str, playlist_id: str) -> bool:
    return playlist_id == self._default_playlist_id(user_id)
```

Add an `ensure_default_playlist(db, user_id)` method that inserts the default playlist if missing and returns the ORM row.

Update `_serialize_playlist` to accept `user_id` and include `is_default`:

```python
"is_default": self._is_default_playlist_id(user_id, playlist.id),
```

Update `list_playlists` to call `ensure_default_playlist` before querying and sort with the default first:

```python
serialized = [self._serialize_playlist(item, user_id) for item in rows]
return sorted(serialized, key=lambda item: (not item["is_default"], item["name"].casefold()))
```

Preserve updated-at ordering for non-default playlists if needed by sorting non-default separately.

Update `rename_playlist` and `delete_playlist` to raise `ValueError("Cannot rename/delete the default playlist")` for default playlist IDs.

Update `PodcastPlaylistResponse`:

```python
class PodcastPlaylistResponse(BaseModel):
    id: str
    name: str
    is_default: bool = False
    created_at: datetime
    updated_at: datetime
    items: List[PodcastPlaylistItemResponse]
```

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_podcast_playlist_service_unit.py -v`

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested. If requested: `git add app/services/content/podcast/podcast_playlist_service.py app/models/content/podcast_schemas.py tests/test_podcast_playlist_service_unit.py && git commit -m "feat: add default podcast now playing playlist"`.

## Task 2: Backend Routes Surface Default Protection Errors

**Files:**

- Modify: `app/api/routers/content_interfaces/podcast_playlist_routes.py`
- Test: `tests/test_podcast_playlist_routes_unit.py`

**Step 1: Write the failing route tests**

Add route-level tests that mocked service `ValueError` maps to HTTP 400 for rename and delete.

```python
async def test_delete_default_playlist_returns_400(client, auth_headers, default_playlist_id):
    response = await client.delete(
        f"/api/podcast/playlists/{default_playlist_id}",
        headers=auth_headers,
    )

    assert response.status_code == 400
    assert "default playlist" in response.json()["detail"]
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_podcast_playlist_routes_unit.py -v`

Expected: FAIL because delete route currently does not catch `ValueError`.

**Step 3: Implement minimal route handling**

In `delete_podcast_playlist`, catch `ValueError` like create/rename already do:

```python
try:
    success = await podcast_playlist_service.delete_playlist(db, user_id, playlist_id)
except ValueError as exc:
    raise HTTPException(status_code=400, detail=str(exc)) from exc
```

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_podcast_playlist_routes_unit.py -v`

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 3: Backend Playback Context Model And Migration

**Files:**

- Modify: `app/models/content/podcast_orm.py`
- Create: `alembic/versions/<revision>_add_podcast_playback_contexts.py`
- Test: `tests/test_podcast_playback_context_service_unit.py`

**Step 1: Write the failing model/service tests**

Create a test file for intended service behavior before writing the service:

```python
async def test_upserts_single_playback_context(db_session, user_id, podcast_episode):
    context = await podcast_playback_context_service.record_single_playback(
        db_session,
        user_id=user_id,
        episode_id=podcast_episode.id,
    )

    assert context["mode"] == "single"
    assert context["playlist_id"] is None
    assert context["current_episode_id"] == podcast_episode.id


async def test_upserts_playlist_playback_context(db_session, user_id, playlist, podcast_episode):
    context = await podcast_playback_context_service.record_playlist_playback(
        db_session,
        user_id=user_id,
        playlist_id=playlist.id,
        episode_id=podcast_episode.id,
    )

    assert context["mode"] == "playlist"
    assert context["playlist_id"] == playlist.id
    assert context["current_episode_id"] == podcast_episode.id
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_podcast_playback_context_service_unit.py -v`

Expected: FAIL because the service/model do not exist.

**Step 3: Add ORM and migration**

In `podcast_orm.py`, add:

```python
class PodcastPlaybackContext(Base):
    __tablename__ = "podcast_playback_contexts"

    user_id: Mapped[str] = mapped_column(Text, primary_key=True)
    mode: Mapped[str] = mapped_column(String(20), nullable=False, default="single")
    playlist_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("podcast_playlists.id", ondelete="SET NULL"),
        nullable=True,
    )
    current_episode_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("podcast_episodes.id", ondelete="SET NULL"),
        nullable=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
    )
```

Create Alembic migration with table, FK constraints, and indexes on `playlist_id` and `current_episode_id`.

**Step 4: Run migration-aware tests if available**

Run: `uv run pytest tests/test_podcast_playback_context_service_unit.py -v`

Expected: still FAIL until service exists, but import/model errors should be resolved.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 4: Backend Playback Context Service

**Files:**

- Create: `app/services/content/podcast/podcast_playback_context_service.py`
- Modify: `app/services/content/podcast/__init__.py` if package exports are needed
- Test: `tests/test_podcast_playback_context_service_unit.py`

**Step 1: Extend failing tests for validation**

Add tests:

```python
async def test_playlist_context_requires_episode_in_playlist(db_session, user_id, playlist, other_episode):
    with pytest.raises(ValueError, match="playlist"):
        await podcast_playback_context_service.record_playlist_playback(
            db_session,
            user_id=user_id,
            playlist_id=playlist.id,
            episode_id=other_episode.id,
        )
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_podcast_playback_context_service_unit.py -v`

Expected: FAIL because validation/upsert is missing.

**Step 3: Implement service**

Create `podcast_playback_context_service.py`:

```python
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import (
    PodcastPlaybackContext,
    PodcastPlaylist,
    PodcastPlaylistItem,
)


class PodcastPlaybackContextService:
    async def record_single_playback(self, db: AsyncSession, *, user_id: str, episode_id: int) -> dict:
        return await self._upsert(db, user_id=user_id, mode="single", episode_id=episode_id, playlist_id=None)

    async def record_playlist_playback(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        playlist_id: str,
        episode_id: int,
    ) -> dict:
        valid = await db.scalar(
            select(PodcastPlaylistItem.id)
            .join(PodcastPlaylist, PodcastPlaylist.id == PodcastPlaylistItem.playlist_id)
            .where(
                PodcastPlaylist.user_id == user_id,
                PodcastPlaylist.id == playlist_id,
                PodcastPlaylistItem.episode_id == episode_id,
            )
        )
        if valid is None:
            raise ValueError("Episode is not in playlist")
        return await self._upsert(db, user_id=user_id, mode="playlist", episode_id=episode_id, playlist_id=playlist_id)

    async def _upsert(self, db: AsyncSession, *, user_id: str, mode: str, episode_id: int, playlist_id: str | None) -> dict:
        context = await db.get(PodcastPlaybackContext, user_id)
        if context is None:
            context = PodcastPlaybackContext(user_id=user_id)
            db.add(context)
        context.mode = mode
        context.playlist_id = playlist_id
        context.current_episode_id = episode_id
        context.updated_at = utc_now()
        await db.commit()
        return self._serialize(context)

    def _serialize(self, context: PodcastPlaybackContext) -> dict:
        return {
            "mode": context.mode,
            "playlist_id": context.playlist_id,
            "current_episode_id": context.current_episode_id,
            "updated_at": context.updated_at,
        }


podcast_playback_context_service = PodcastPlaybackContextService()
```

Adjust commit behavior if session start should own the final commit; for isolated service tests, commit is acceptable unless it conflicts with existing test transaction patterns.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_podcast_playback_context_service_unit.py -v`

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 5: Session Start Records Playback Context

**Files:**

- Modify: `app/models/content/podcast_schemas.py`
- Modify: `app/api/routers/content_interfaces/podcast_session_routes.py`
- Modify: `app/services/content/podcast/podcast_service.py`
- Test: `tests/test_podcast_session_routes_unit.py`
- Test: `tests/test_podcast_session_v2_service_unit.py`

**Step 1: Write failing tests**

Add a route/service test that starting a session with playlist context records playlist mode. Add a single-mode test for missing context.

```python
async def test_start_v2_records_playlist_playback_context(client, auth_headers, playlist, episode):
    response = await client.post(
        "/api/podcast/session/start-v2",
        headers=auth_headers,
        json={
            "episode_id": episode.id,
            "listening_mode": "normal",
            "playback_mode": "playlist",
            "playlist_id": playlist.id,
        },
    )

    assert response.status_code == 200
    context = await load_playback_context_for_test(playlist.user_id)
    assert context.mode == "playlist"
    assert context.playlist_id == playlist.id
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_podcast_session_routes_unit.py tests/test_podcast_session_v2_service_unit.py -v`

Expected: FAIL because request fields and context writes are missing.

**Step 3: Implement request fields and service call**

In `ListeningSessionRequest`:

```python
playback_mode: Literal["single", "playlist"] = "single"
playlist_id: Optional[str] = None
```

In `start_session_v2`, pass these to `podcast_service.start_listening_session_v2`.

In `podcast_service.start_listening_session_v2`, after session creation, record context for normal mode:

```python
if listening_mode == "normal" and playback_mode == "playlist" and playlist_id:
    await podcast_playback_context_service.record_playlist_playback(...)
elif listening_mode == "normal":
    await podcast_playback_context_service.record_single_playback(...)
```

Do not record playlist context for intensive mode.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_podcast_session_routes_unit.py tests/test_podcast_session_v2_service_unit.py -v`

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 6: Continue Service Emits Playback Mode Metadata

**Files:**

- Modify: `app/services/content/core/continue_items_service.py`
- Test: `tests/test_content_continue_service_unit.py`

**Step 1: Write failing tests**

Add tests for single and playlist mode continue metadata.

```python
async def test_podcast_continue_item_marks_single_mode(db_session, user_id, episode_progress):
    item = await _build_podcast_continue_item(db_session, user_id)

    assert item["playback_mode"] == "single"
    assert item["subtitle"] == "Resume single podcast episode"
    assert "playlist_id" not in item or item["playlist_id"] is None


async def test_podcast_continue_item_marks_playlist_mode_and_next_episode(db_session, user_id, playlist_with_two_episodes):
    await podcast_playback_context_service.record_playlist_playback(
        db_session,
        user_id=user_id,
        playlist_id=playlist_with_two_episodes.id,
        episode_id=playlist_with_two_episodes.items[0].episode_id,
    )

    item = await _build_podcast_continue_item(db_session, user_id)

    assert item["playback_mode"] == "playlist"
    assert item["playlist_id"] == playlist_with_two_episodes.id
    assert item["playlist_name"] == "Play Queue"
    assert item["next_episode_title"]
    assert item["path"].startswith(f"/podcast/playlist/{playlist_with_two_episodes.id}")
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_content_continue_service_unit.py -v`

Expected: FAIL because continue items have no playback mode metadata.

**Step 3: Implement minimal continue metadata**

In `_build_podcast_continue_item`, load `PodcastPlaybackContext` for `user_id` and join playlist if context is playlist mode.

For single mode, add:

```python
"playback_mode": "single",
"subtitle": "Resume single podcast episode",
```

For playlist mode, compute current and next positions from ordered `PodcastPlaylist.items`:

```python
"playback_mode": "playlist",
"playlist_id": playlist.id,
"playlist_name": playlist.name,
"next_episode_id": next_episode.id if next_episode else None,
"next_episode_title": next_episode.title if next_episode else None,
"subtitle": f"Resume {playlist.name} queue",
"path": f"/podcast/playlist/{quote(playlist.id, safe='')}?resume_episode={episode.id}",
```

If context is invalid, fall back to single mode.

If the context episode is ended or has no useful resume point but a next playlist episode exists, select the next episode as the continue target.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_content_continue_service_unit.py -v`

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 7: Shared API Types And Playlist Utilities

**Files:**

- Modify: `packages/api/src/endpoints/podcast.ts`
- Modify: `apps/web/src/api/podcast.ts`
- Modify: `apps/web/src/utils/podcastPlaylists.ts`
- Modify: `apps/mobile/src/utils/podcastPlaylists.ts`
- Test: `apps/web/src/utils/podcastPlaylists.test.ts`
- Test: `apps/mobile/src/utils/podcastPlaylists.test.ts`

**Step 1: Write failing utility tests**

Add tests that server `is_default` maps to client `isDefault`, and default is sorted first.

```ts
expect(playlists[0]).toMatchObject({
  name: "Play Queue",
  isDefault: true,
});
```

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/web test src/utils/podcastPlaylists.test.ts`

Run: `pnpm --filter @lumoralingo/mobile test src/utils/podcastPlaylists.test.ts`

Expected: FAIL because `isDefault` is missing.

**Step 3: Implement mapping**

Add `is_default?: boolean` to API playlist types and `isDefault: boolean` to app playlist utility types.

Update mapping:

```ts
isDefault: Boolean(playlist.is_default),
```

Update `toServerPlaylist` for legacy import to include `is_default: playlist.isDefault ?? false` only if the shared server type requires it; otherwise omit it.

Update sort helper to put default first:

```ts
if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
```

**Step 4: Run tests to verify they pass**

Run both utility test commands again.

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 8: Web Playlist UI And Playlist Resume Route

**Files:**

- Modify: `apps/web/src/views/podcast/PodcastPlaylistsView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastPlaylistDetailView.tsx`
- Modify: `apps/web/src/components/podcast/PlaylistPickerDialog.tsx`
- Test: `apps/web/src/views/podcast/PodcastPlaylistDetailView.behavior.test.tsx` or nearest existing behavior test file
- Test: `apps/web/src/components/podcast/PlaylistPickerDialog.behavior.test.tsx` if present or create focused behavior test

**Step 1: Write failing behavior tests**

Test that the default playlist delete button is absent/disabled and that `resume_episode` starts playlist playback with a queue.

```tsx
expect(screen.getByText("Play Queue")).toBeVisible();
expect(screen.queryByLabelText(/delete playlist now playing/i)).not.toBeInTheDocument();
```

For playlist detail, mock `usePodcast().playEpisode` and assert the fourth queue arg plus fifth context arg.

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/web test:ui src/views/podcast/PodcastPlaylistDetailView.behavior.test.tsx`

Expected: FAIL because UI does not know default playlists or resume route.

**Step 3: Implement minimal UI changes**

In playlist list:

- Render badge for `playlist.isDefault`.
- Do not render delete button for default playlist.

In playlist detail:

- Do not render rename button for default playlist.
- Read `resume_episode` from `useSearchParams`.
- After items load, find target episode and call:

```ts
playEpisode(target.episode, target.feed, null, playbackQueue, {
  mode: "playlist",
  playlistId: playlist.id,
  playlistName: playlist.name,
});
```

- Replace URL to remove `resume_episode`.

In picker dialog:

- Rely on default-first list.
- Adjust empty copy defensively, but normal authenticated state should have `Play Queue`.

**Step 4: Run tests to verify they pass**

Run targeted web behavior tests.

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 9: Web PodcastContext Persists Queue Context To Session Start

**Files:**

- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify: `apps/web/src/api/podcast.ts`
- Test: `apps/web/src/context/PodcastContext.behavior.test.tsx` or existing podcast context test file

**Step 1: Write failing test**

Mock session start and call `playEpisode` with playlist context. Assert `startV2` payload contains `playback_mode` and `playlist_id`. Add a single-play test that sends `single` or omits playlist ID.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui src/context/PodcastContext.behavior.test.tsx`

Expected: FAIL because session start has no playback context payload.

**Step 3: Implement context argument**

Add type:

```ts
type PodcastPlaybackContext =
  | { mode: "single" }
  | { mode: "playlist"; playlistId: string; playlistName?: string };
```

Extend `playEpisode` signature with optional fifth arg.

Store playlist context in a ref next to `playbackQueueRef`.

When starting v2 session, send:

```ts
podcastApi.startListeningSessionV2(episode.id, "normal", playbackContext)
```

or update the existing API helper shape.

In `playNextInQueue`, pass the stored playlist context when calling `playEpisode` for the next item.

Single callers do not pass context and should record single mode.

**Step 4: Run tests to verify they pass**

Run targeted context tests.

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 10: Web Nav Continue Signal

**Files:**

- Modify: `apps/web/src/views/navDashboard/types.ts`
- Modify: `apps/web/src/views/navDashboard/continueItems.ts`
- Modify: `apps/web/src/views/NavDashboard.tsx`
- Test: `apps/web/src/views/navDashboard/continueItems.test.ts`
- Test: `apps/web/src/views/NavDashboard.behavior.test.tsx`

**Step 1: Write failing tests**

In `continueItems.test.ts`, add queue/single podcast records and expect:

```ts
expect(items[0]).toMatchObject({
  playbackMode: "playlist",
  playbackModeLabel: "QUEUE",
  actionText: "Continue playlist",
  nextEpisodeTitle: "Episode 2",
});
```

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/web test src/views/navDashboard/continueItems.test.ts`

Expected: FAIL because fields are not mapped.

**Step 3: Implement mapping and rendering**

Extend types with optional:

```ts
playback_mode?: "single" | "playlist";
playlist_id?: string | null;
playlist_name?: string | null;
next_episode_title?: string | null;
```

Map to camelCase fields and action text.

In `NavDashboard.tsx`, render a compact badge/footer for podcast Continue cards:

- `QUEUE` for playlist mode.
- `SINGLE` for single mode.
- `Next: ...` when available.

**Step 4: Run tests to verify they pass**

Run targeted tests.

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 11: Mobile Playlist UI And Route Resume

**Files:**

- Modify: `apps/mobile/app/podcast/playlists.tsx`
- Modify: `apps/mobile/app/podcast/playlist/[playlistId].tsx`
- Modify: `apps/mobile/src/features/podcast/PodcastPlaylistModal.tsx`
- Test: `apps/mobile/src/features/podcast/PodcastPlaylistModal.jest.test.tsx`
- Test: add `apps/mobile/src/features/podcast/PodcastPlaylistDetailScreen.jest.test.tsx` if route-level testing helper exists, otherwise use a focused Vitest contract test for playlist queue builder extraction.

**Step 1: Write failing tests**

Test default playlist cannot be deleted/renamed in visible UI. Test `resume_episode` starts playlist playback path after items load.

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile run test:jest apps/mobile/src/features/podcast/PodcastPlaylistModal.jest.test.tsx`

Run focused new test if added.

Expected: FAIL because UI does not know `isDefault` and playlist detail does not handle queue start.

**Step 3: Implement minimal mobile UI changes**

In playlists screen:

- Render `Play Queue` first through sorted utility result.
- Show a default badge.
- Hide delete button for `item.isDefault`.

In playlist detail:

- Add `resume_episode` to `useLocalSearchParams`.
- Include `audio_url`, `duration_seconds`, and progress fields in `EpisodeBatchItem.episode` type.
- Build `queue = items.map((item) => item.episode)`.
- On row press or resume query, call `audioService.playEpisode(targetEpisode, startPosition, "normal", { mode: "playlist", playlistId: playlist.id, playlistName: playlist.name, queue })` and navigate to `/podcast/player`.

In modal:

- Keep default-first options.
- Ensure `Already Added` still works for default playlist.

**Step 4: Run tests to verify they pass**

Run targeted mobile tests.

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 12: Mobile AudioService Queue Autoplay

**Files:**

- Modify: `apps/mobile/src/services/AudioService.ts`
- Modify: `packages/store/src/modules/podcast/types.ts` if queue context should be visible to UI
- Modify: `packages/store/src/modules/podcast/store.ts` if queue context should be visible to UI
- Test: `apps/mobile/src/services/AudioService.test.ts`

**Step 1: Write failing AudioService tests**

Add tests:

```ts
it("autoplays the next playlist episode when the current episode finishes", async () => {
  await audioService.playEpisode(firstEpisode, 0, "normal", {
    mode: "playlist",
    playlistId: "pl_now",
    playlistName: "Play Queue",
    queue: [firstEpisode, secondEpisode],
  });

  await emitDidJustFinishForCurrentPlayer();

  expect(usePodcastStore.getState().currentEpisode?.id).toBe(secondEpisode.id);
});

it("moves direct playback to the end of Play Queue", async () => {
  await audioService.playEpisode(firstEpisode, 0, "normal", playlistContext);
  await audioService.playEpisode(singleEpisode, 0, "normal", { mode: "single" });

  await emitDidJustFinishForCurrentPlayer();

  expect(usePodcastStore.getState().currentEpisode?.id).toBe(singleEpisode.id);
});
```

Use existing mock-player helpers in `AudioService.test.ts` rather than introducing a new player mock.

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test src/services/AudioService.test.ts`

Expected: FAIL because queue support is missing.

**Step 3: Implement minimal queue state**

In `AudioService.ts`, add context fields:

```ts
type PodcastPlaybackContext =
  | { mode: "single" }
  | { mode: "playlist"; playlistId: string; playlistName?: string; queue: PodcastEpisode[] };

private playbackContext: PodcastPlaybackContext = { mode: "single" };
```

Extend `playEpisode` signature:

```ts
async playEpisode(
  episode: PodcastEpisode,
  startPosition?: number,
  listeningMode: ListeningMode = "normal",
  playbackContext: PodcastPlaybackContext = { mode: "single" },
)
```

Set `this.playbackContext` at the start of a new episode.

When starting v2 session, pass playback context to `podcastApi.session.startV2`.

In both Expo Audio and Media3 finish handlers, after marking finished and ending session, call a helper:

```ts
private async playNextFromQueueIfAvailable(finishedEpisodeId: number) {
  const context = this.playbackContext;
  if (context.mode !== "playlist") return;
  const index = context.queue.findIndex((item) => item.id === finishedEpisodeId);
  const next = index >= 0 ? context.queue[index + 1] : null;
  if (!next) {
    this.playbackContext = { mode: "single" };
    return;
  }
  await this.playEpisode(next, 0, "normal", context);
}
```

Guard against double-finish by reusing existing `hasMarkedCurrentEpisodeFinished` behavior.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test src/services/AudioService.test.ts`

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 13: Mobile Nav Continue Signal And Route Mapping

**Files:**

- Modify: `apps/mobile/src/features/nav/navTypes.ts`
- Modify: `apps/mobile/src/features/nav/queries.ts`
- Modify: `apps/mobile/src/features/nav/navDashboardBuilders.ts`
- Modify: `apps/mobile/src/features/nav/screens/NavScreen.tsx`
- Modify: `apps/mobile/src/utils/mobileRouteMapper.ts`
- Test: `apps/mobile/src/features/nav/navDashboardBuilders.test.ts`
- Test: `apps/mobile/src/utils/mobileRouteMapper.jest.test.ts`

**Step 1: Write failing tests**

Add a nav builder test for queue metadata and route mapper test:

```ts
expect(mapBackendRouteToMobile("/podcast/playlist/pl_1?resume_episode=42")).toBe(
  "/podcast/playlist/pl_1?resume_episode=42",
);
```

Builder expectation:

```ts
expect(items[0]).toMatchObject({
  playbackMode: "playlist",
  playbackModeLabel: "QUEUE",
  actionText: "Continue playlist",
  nextEpisodeTitle: "Episode 2",
});
```

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test src/features/nav/navDashboardBuilders.test.ts`

Run: `pnpm --filter @lumoralingo/mobile run test:jest apps/mobile/src/utils/mobileRouteMapper.jest.test.ts`

Expected: FAIL because fields are missing.

**Step 3: Implement mapping and rendering**

Extend mobile continue types with backend snake_case fields and builder camelCase fields.

In `NavScreen.tsx`, replace hardcoded `Continue` footer for podcast cards when action text exists:

```tsx
<Text>{item.actionText ?? "Continue"}</Text>
```

Render compact mode label next to the footer icon for podcast items.

Keep route mapper behavior stable. If fallback already preserves playlist paths, only add tests; otherwise add explicit playlist branch.

**Step 4: Run tests to verify they pass**

Run targeted mobile nav tests.

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 14: Web/Mobile Add-To-Playlist Flows Use Default Playlist Naturally

**Files:**

- Modify: `apps/mobile/src/features/podcast/screens/PodcastHomeScreen.tsx`
- Modify: `apps/mobile/app/podcast/[id].tsx`
- Modify: `apps/mobile/app/podcast/preview.tsx`
- Modify: `apps/mobile/app/podcast/player.tsx`
- Modify: `apps/web/src/components/podcast/PlaylistPickerDialog.tsx` if not completed earlier
- Test: existing mobile/web playlist add tests where available

**Step 1: Write failing tests**

Add or update tests to assert add-to-playlist flows no longer show “No playlists” when only default playlist exists.

**Step 2: Run tests to verify they fail**

Run relevant focused tests for mobile home/detail/player and web picker.

Expected: FAIL where copy still assumes no playlists.

**Step 3: Implement copy/flow changes**

Because backend list always returns `Play Queue`, remove “create a playlist first” branches from authenticated success paths. Keep error handling for API failure.

For simple mobile `Alert.alert` pickers, the first option should be `Play Queue` because utilities sort it first.

**Step 4: Run tests to verify they pass**

Run focused tests again.

Expected: PASS.

**Step 5: Commit if requested**

Do not commit unless explicitly requested.

## Task 15: Documentation Update After Feature Is Implemented

**Files:**

- Modify: `docs/playbooks/podcast-system-runtime.md`
- Optional Modify: `AGENTS.md` only if a stable repo memory contract must be added after verification

**Step 1: Write docs update after implementation**

Update the Playlists section to say:

```md
- Podcast playlists are server-backed per account and include a protected default `Play Queue` playlist.
- Starting playback from a playlist records persistent playback context so Continue Learning can resume queue playback.
- Web `PodcastContext` and Mobile `AudioService` both autoplay the next playlist episode when queue mode is active.
- Direct episode playback adds or moves the episode to the end of `Play Queue`, then starts from that queue item.
```

**Step 2: Verify docs are consistent with implementation**

Run: `pnpm --filter @lumoralingo/web typecheck`

Run: `pnpm --filter @lumoralingo/mobile typecheck`

Expected: PASS before documenting stable behavior.

**Step 3: Commit if requested**

Do not commit unless explicitly requested.

## Final Verification

Run focused gates first:

```powershell
uv run pytest tests/test_podcast_playlist_service_unit.py tests/test_podcast_playback_context_service_unit.py tests/test_content_continue_service_unit.py tests/test_podcast_session_routes_unit.py -v
pnpm --filter @lumoralingo/web test src/utils/podcastPlaylists.test.ts src/views/navDashboard/continueItems.test.ts
pnpm --filter @lumoralingo/mobile test src/utils/podcastPlaylists.test.ts src/services/AudioService.test.ts src/features/nav/navDashboardBuilders.test.ts
pnpm --filter @lumoralingo/mobile run test:jest
```

Then run type/lint gates:

```powershell
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/web lint
pnpm --filter @lumoralingo/mobile lint
```

If time permits, run the broader gate:

```powershell
pnpm test:ci
```

Manual smoke checklist:

- Web `/podcast/playlists` shows `Play Queue` first and cannot delete it.
- Web add-to-playlist shows `Play Queue` first.
- Web playing from `Play Queue` autoplays the next item.
- Web direct feed play stops after the single episode.
- Web `/nav` Continue card shows `SINGLE` or `QUEUE` correctly.
- Mobile playlists show `Play Queue` first and cannot delete it.
- Mobile playing from a playlist autoplays next.
- Mobile direct episode play moves the item to the end of `Play Queue`.
- Mobile `/nav` Continue card shows the same single/queue signal as Web.
