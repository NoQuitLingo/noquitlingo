# Podcast Playlists And Current Playback List Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the user-visible default `Play Queue` playlist model with user-created podcast playlists plus a player-owned current podcast playback list.

**Architecture:** Keep podcast playlists as saved user collections. Move active playback continuity into source-based podcast playback context (`channel`, `playlist`, or `single`) and expose current-list preview/next resolution from that context. Web and Mobile must share playback semantics; Mobile gets the richer current-list panel first.

**Tech Stack:** FastAPI, SQLAlchemy 2.0 async ORM, Alembic, Pydantic, pytest, React/Vite/Vitest, Expo React Native, expo-audio, Zustand, React Query.

---

## References

- Product design: `docs/plans/2026-06-03-podcast-playlists-current-playback-list-design.md`
- Superseded design: `docs/plans/2026-06-02-podcast-now-playing-playlist-design.md`
- Podcast runtime playbook: `docs/playbooks/podcast-system-runtime.md`

## Ground Rules

- The product is not customer-facing yet; prefer clean refactor over legacy user-visible compatibility.
- Do not treat current playback state as a user playlist.
- Do not expose a default `Play Queue` in Podcast tabs or add-to-playlist surfaces.
- Direct playback must start immediately and must not wait for current-list hydration.
- Keep user-created playlist data.
- Align Web and Mobile playback semantics in the same migration.
- Do not commit unless the user explicitly asks for a commit.

## Task 1: Backend Source Context Contract

**Files:**

- Modify: `app/models/content/podcast_orm.py`
- Modify: `app/models/content/podcast_schemas.py`
- Modify: `app/services/content/podcast/podcast_playback_context_service.py`
- Create/modify: `alembic/versions/<revision>_update_podcast_playback_context_source.py`
- Test: `tests/test_podcast_playback_context_service_unit.py`

**Steps:**

1. Add tests for recording channel, playlist, and single source contexts.
2. Verify tests fail against the current playlist-only context model.
3. Evolve `PodcastPlaybackContext` from `mode`/`playlist_id` only into source context fields:
   - `source_type`: `channel`, `playlist`, `single`
   - `source_id`: string; for `single`, set it to the current episode ID string so context shape stays uniform
   - `current_episode_id`
   - `order_mode`: `ordered` or `shuffle`
   - optional `order_seed`
   - optional `source_order` JSON for sort/filter/cursor metadata
4. Keep `updated_at` and cache invalidation on context updates.
5. Validate playlist context belongs to the user and contains the current episode.
6. Validate channel context belongs to a subscribed/accessible podcast feed.
7. Run backend context tests.

## Task 2: Remove User-Visible Default Play Queue Contract

**Files:**

- Modify: `app/services/content/podcast/podcast_playlist_service.py`
- Modify: `app/api/routers/content_interfaces/podcast_playlist_routes.py`
- Modify: `packages/api/src/endpoints/podcast.ts`
- Modify: `apps/mobile/src/utils/podcastPlaylists.ts`
- Modify: `apps/web/src/utils/podcastPlaylists.ts`
- Test: `tests/test_podcast_playlist_service_unit.py`
- Test: `tests/test_podcast_playlist_routes.py`

**Steps:**

1. Add tests that `GET /api/podcast/playlists` returns user-created playlists only.
2. Add tests that add-to-playlist/client playlist utilities do not surface default/protected queue entries.
3. Stop auto-creating the default playlist in `list_playlists`.
4. Remove or deprecate direct-play default queue behavior from the playlist service.
5. Keep user-created playlist CRUD unchanged.
6. If legacy default rows can exist, filter them from list responses until a data migration removes them.
7. Remove, retire, or make internal-only the direct-play default queue endpoint and shared API helper (`appendEpisodeToPlayQueueForPlay`) so Web/Mobile clients cannot accidentally call it.
8. Run playlist service and route tests.

## Task 3: Current Podcast Playback List API

**Files:**

- Modify/create: `app/api/routers/content_interfaces/podcast_session_routes.py` or a dedicated playback-context route module
- Modify: `app/services/content/podcast/podcast_service.py`
- Modify/create: current-list service under `app/services/content/podcast/`
- Modify: `app/models/content/podcast_schemas.py`
- Modify: `packages/api/src/endpoints/podcast.ts`
- Test: backend unit tests for current-list preview and next resolution

**Steps:**

1. Define response shape for current podcast playback list preview:
   - source type/name
   - current episode
   - order mode
   - upcoming episodes, limited to N
   - pagination metadata such as `next_cursor`, or an explicit `is_complete` flag when the preview is capped
2. Add source-context update support for channel, playlist, and single playback.
3. Add a read path for current-list preview from persisted source context.
4. Add next-episode resolution for completion.
5. Add order-mode switch support for `ordered` and `shuffle`.
6. For channel sources, resolve from podcast feed episode order without materializing a giant playlist.
7. For playlist sources, resolve from `podcast_playlist_items.position`.
8. Run backend tests.

## Task 3.5: Session And Analytics Source Context

**Files:**

- Modify: `packages/shared/src/utils/podcastSessionTracker.ts`
- Modify: `apps/web/src/context/podcast/PodcastSessionTracker.ts` or caller payloads
- Modify: `apps/mobile/src/services/AudioService.ts`
- Modify: `app/api/routers/content_interfaces/podcast_session_routes.py`
- Modify analytics event builders if podcast play/pause events include context
- Test: `tests/test_podcast_session_v2_routes_unit.py`
- Test: Web/Mobile session or analytics tests where available

**Steps:**

1. Extend session start payloads to carry source context consistently:
   - `source_type`
   - `source_id`
   - `source_name` when available
   - `order_mode`
2. Keep intensive listening episode-focused unless a separate source-based intensive flow is designed.
3. Ensure Mobile `AudioService` and Web `PodcastContext` pass the same context shape.
4. Ensure analytics/playback events do not lose whether playback came from channel, playlist, or single episode.
5. Add tests that session start records source context and preserves existing progress semantics.

## Task 4: Direct Channel Playback Semantics

**Files:**

- Modify: `apps/mobile/app/podcast/[id].tsx`
- Modify: `apps/mobile/app/podcast/player.tsx`
- Modify: `apps/mobile/src/services/AudioService.ts`
- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify relevant Web feed detail route/view files
- Test: `apps/mobile/src/services/AudioService.test.ts`
- Test: Web PodcastContext behavior tests

**Steps:**

1. Ensure channel episode tap starts audio immediately.
2. Pass channel source context from feed detail into player/audio service when available.
3. Do not call `appendEpisodeToPlayQueueForPlay` before playback.
4. Hydrate current-list preview in the background.
5. If source context setup fails, keep playback as `single` instead of blocking playback.
6. Keep route-only player entry able to play a single episode when no source context exists.
7. When the client is offline or upcoming source items cannot be resolved, preserve immediate playback and degrade current-list preview/next resolution to `single` or downloaded-source behavior instead of failing playback.
8. Run Mobile AudioService and Web context tests.

## Task 5: Playlist Playback Semantics

**Files:**

- Modify: `apps/mobile/src/features/podcast/PodcastPlaylistList.tsx`
- Modify: `apps/mobile/app/podcast/playlist/[playlistId].tsx`
- Modify: `apps/web/src/views/podcast/PodcastPlaylistsView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastPlaylistDetailView.tsx`
- Test: existing playlist detail/list behavior tests

**Steps:**

1. Keep playlist list as user-created playlists only.
2. `Play` on a playlist starts playlist source context.
3. Tapping a playlist episode starts playlist source context from that episode.
4. Remove auto-start-through-detail behavior for Continue routes.
5. Keep playlist detail for collection management, not hidden playback bootstrapping.
6. Consider moving reorder/delete into edit mode later; do not expand scope unless required for fit.
7. Run playlist tests.

## Task 6: Add-To-Playlist Cleanup

**Files:**

- Modify: `apps/mobile/src/features/podcast/PodcastPlaylistModal.tsx`
- Modify: `apps/mobile/app/podcast/[id].tsx`
- Modify: `apps/mobile/app/podcast/player.tsx`
- Modify: Web playlist picker dialog/components
- Test: modal tests where available

**Steps:**

1. Ensure only user-created playlists appear in add-to-playlist surfaces.
2. Update empty state copy to explain creating a saved podcast playlist.
3. Remove any `Play Queue`/current-list language from the modal.
4. Keep duplicate-add feedback for saved playlists.
5. Run modal tests.

## Task 7: Continue Learning Routing

**Files:**

- Modify: `app/services/content/core/continue_items_service.py`
- Modify: `apps/mobile/src/utils/mobileRouteMapper.ts`
- Modify: `apps/mobile/src/features/nav/navDashboardBuilders.ts`
- Modify: `apps/web/src/views/navDashboard/continueItems.ts`
- Test: backend continue tests
- Test: Mobile nav builder/route mapper tests
- Test: Web continue item tests

**Steps:**

1. Continue should read persisted source context.
2. Continue should target the podcast player directly for normal podcast playback.
3. Continue payload should include source type/name and order mode when useful.
4. Remove playlist-detail `resume_episode` as the normal route for source-context playback.
5. Keep single-episode fallback for missing/invalid context.
6. Run backend, Mobile, and Web continue tests.

## Task 8: Mobile Current Podcast List UI

**Files:**

- Modify: `apps/mobile/app/podcast/player.tsx`
- Modify/create: `apps/mobile/src/features/podcast/CurrentPodcastListSheet.tsx`
- Modify mini/floating player surface if present
- Test: Mobile component tests where feasible

**Steps:**

1. Add a `Current List` button/icon to the full podcast player.
2. Add the same entry to the podcast mini/floating player if that surface is available.
3. Add a bottom sheet titled `Current Podcast List`.
4. Render source line `From <source name>`.
5. Render `In order` / `Shuffle` toggle.
6. Render current episode and upcoming episodes.
7. Row tap plays the selected episode within the same source context.
8. Do not add reorder/delete/manual current-list editing in v1.
9. Run Mobile typecheck and relevant tests.

## Task 8.5: Web Minimum Source-Context UI

**Files:**

- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify Web player/mini-player surface that displays current podcast playback
- Test: relevant Web behavior tests

**Steps:**

1. Show the active podcast source context in the Web player surface, even if Web does not ship a full current-list panel in v1.
2. Ensure Web has no current podcast playback list entry in playlist tabs.
3. Document any intentional Web UI gap if Mobile ships the richer panel first.
4. Run Web typecheck and relevant behavior tests.

## Task 9: Shuffle Mode

**Files:**

- Modify backend current-list service and schemas
- Modify: `apps/mobile/app/podcast/player.tsx`
- Modify: `apps/mobile/src/services/AudioService.ts`
- Modify Web playback context if UI exposes shuffle
- Test: backend shuffle/next-resolution tests
- Test: Mobile playback tests

**Steps:**

1. Add order-mode update endpoint or session-context update path.
2. Preserve current episode when toggling shuffle.
3. For playlist source, shuffle all playlist items.
4. For channel source, shuffle source-backed episode IDs when the backend can resolve them.
5. If full channel shuffle is not ready, label or defer channel shuffle instead of pretending loaded-page shuffle is complete.
6. Run shuffle tests.

## Task 10: Verification Gate

**Commands:**

- `uv run pytest tests/test_podcast_playlist_service_unit.py tests/test_podcast_playback_context_service_unit.py tests/test_continue_items_service_unit.py tests/test_podcast_session_v2_routes_unit.py -v`
- `pnpm --filter @lumoralingo/mobile exec vitest run src/services/AudioService.test.ts`
- `pnpm --filter @lumoralingo/mobile run test:jest src/features/podcast/PodcastPlaylistDetailScreen.jest.test.tsx`
- `pnpm --filter @lumoralingo/mobile typecheck`
- `pnpm --filter @lumoralingo/mobile run lint:styles`
- `pnpm --filter @lumoralingo/web typecheck`
- Relevant Web behavior tests for PodcastContext, playlist detail, and Continue cards
- Offline/download smoke or focused tests for preserving playback when current-list preview cannot hydrate
- `git diff --check`

**Completion criteria:**

- No user-visible default `Play Queue` remains.
- Direct channel playback is instant.
- Channel playback continues from channel source context.
- Playlist playback continues from playlist source context.
- Add-to-playlist only shows saved user playlists.
- Continue opens/resumes player context directly.
- Mobile player exposes current podcast playback list from player surfaces.
