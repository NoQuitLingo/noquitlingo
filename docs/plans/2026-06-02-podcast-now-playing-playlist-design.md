# Podcast Play Queue Playlist Design

## Goal

Add a persistent default podcast playlist named `Play Queue` so learners can queue multiple podcast episodes, start playback from that queue or any playlist, and keep listening episode-by-episode without repeated manual navigation. Direct episode play uses `Play Queue`: the clicked episode is added or moved to the end, starts immediately, and naturally stops after completion when there is no next item.

## Product Contract

- Every authenticated user has one server-backed `Play Queue` podcast playlist.
- `Play Queue` appears first in Web and Mobile playlist lists.
- `Play Queue` is a real playlist: users can add, remove, reorder, and play its episodes like any other playlist.
- `Play Queue` cannot be renamed or deleted.
- Directly tapping a podcast episode outside a playlist adds or moves that episode to the end of `Play Queue` and starts playback from it.
- If the direct-play episode already exists in `Play Queue`, it moves to the end instead of creating a duplicate.
- `Play Queue` is capped at a bounded size; when it exceeds the cap, old front items are trimmed.
- Starting playback from any playlist enters queue mode.
- Queue mode automatically plays the next playlist episode when the current episode finishes.
- Starting direct playback supersedes any previous queue context with the updated `Play Queue` context.
- Adding an episode to a playlist while listening does not switch playback mode by itself; only playing from a playlist starts queue mode.

## Continue Learning Contract

`/nav` must signal podcast playback mode on Continue Learning cards.

Direct-play queue mode:

- Badge/copy: `Play Queue` or compact `QUEUE`.
- Action copy: `Continue queue`.
- Behavior: resume the `Play Queue` item. If it is still the last queue item, playback pauses after it finishes.

Playlist mode:

- Badge/copy: `Play Queue`, `Playlist: <name>`, or compact `QUEUE`.
- Action copy: `Continue playlist`.
- If a next playlist item exists, show a short signal such as `Next: <episode title>`.
- Behavior: resume the active playlist context and continue to the next playlist episode after completion.

The signal must come from persisted playback context, not from guessing based on the current episode ID. An episode can exist in a playlist while the active context is `Play Queue` or another playlist.

## Relevant Current Code Context

Backend playlist ownership:

- `app/services/content/podcast/podcast_playlist_service.py` owns playlist CRUD and item ordering.
- `app/api/routers/content_interfaces/podcast_playlist_routes.py` exposes `/api/podcast/playlists*`.
- `app/models/content/podcast_orm.py` contains `PodcastPlaylist` and `PodcastPlaylistItem`.
- `app/models/content/podcast_schemas.py` contains `PodcastPlaylistResponse` and request schemas.

Backend continue ownership:

- `app/api/routers/content_interfaces/content_continue.py` exposes `GET /api/content/continue`.
- `app/services/content/core/continue_items_service.py::_build_podcast_continue_item` currently builds one podcast card from `PodcastEpisodeProgress` only.
- Current podcast continue paths use `/podcast/feed/{feed_id}?resume_episode={episode_id}` for normal playback and `/player/podcast/{episode_id}` for intensive playback.

Backend playback progress/session ownership:

- `PodcastEpisodeProgress` remains the progress authority.
- `app/services/content/podcast/podcast_session_service.py` writes progress through v2 session snapshots and sets `last_mode` to `podcast_normal` or `podcast_intensive`.
- `app/api/routers/content_interfaces/podcast_session_routes.py::start_session_v2` is the best existing write boundary for recording normal-playback context because both Web and Mobile start a v2 session when playback begins.

Web ownership:

- `apps/web/src/context/PodcastContext.tsx` already supports an in-memory `PlaybackQueueItem[]` through `playEpisode(..., queue)` and plays the next queue item on end.
- `apps/web/src/views/podcast/PodcastPlaylistDetailView.tsx` already builds `playbackQueue` and passes it to `playEpisode`.
- `apps/web/src/views/podcast/PodcastPlaylistsView.tsx` renders playlist list/delete actions.
- `apps/web/src/components/podcast/PlaylistPickerDialog.tsx` renders add-to-playlist choices.
- `apps/web/src/views/navDashboard/continueItems.ts` maps backend Continue records to cards.
- `apps/web/src/views/NavDashboard.tsx` renders `Pick up where you left off` cards and navigates to `item.path`.

Mobile ownership:

- `apps/mobile/src/utils/podcastPlaylists.ts` maps server playlists and still imports legacy local playlist data once.
- `apps/mobile/app/podcast/playlists.tsx` renders playlist list/delete actions.
- `apps/mobile/app/podcast/playlist/[playlistId].tsx` renders playlist detail, reorder/remove, and currently opens `/podcast/player` with only `episodeId`.
- `apps/mobile/app/podcast/player.tsx` starts playback from a route episode ID and supports add-to-playlist modal actions.
- `apps/mobile/src/services/AudioService.ts` owns native normal podcast playback, v2 session starts, completion handling, and currently has no playlist queue state.
- `packages/store/src/modules/podcast/store.ts` stores current podcast player state; it currently has no queue or playback-context fields.
- `apps/mobile/src/features/nav/queries.ts` fetches `/api/content/continue`.
- `apps/mobile/src/features/nav/navDashboardBuilders.ts` maps Continue records to mobile Continue cards.
- `apps/mobile/src/features/nav/screens/NavScreen.tsx` renders the mobile `Pick up where you left off` cards.
- `apps/mobile/src/utils/mobileRouteMapper.ts` maps backend podcast feed continue paths to `/podcast/player?episodeId=...&resume=1`.

## Data Model Decision

Use two backend concepts:

- Existing `podcast_playlists` and `podcast_playlist_items` for playlist contents.
- New per-user playback context for mode signaling and queue resume.

Default playlist identity:

- The default playlist is identified by a deterministic backend-generated ID for each user.
- Backend computes `is_default` by comparing `playlist.id` with that deterministic ID.
- No client should hard-code or derive the default playlist ID.
- `PodcastPlaylistResponse` adds `is_default: bool = False`.

Playback context table:

```text
podcast_playback_contexts
- user_id text primary key
- mode text not null               -- single | playlist
- playlist_id text nullable         -- set only for playlist mode
- current_episode_id integer nullable
- updated_at timestamptz not null
```

This table is separate from `PodcastEpisodeProgress` because progress answers “where did the learner stop in this episode?” while playback context answers “should continuing this episode also continue a playlist queue?”

## Backend API Contract

Playlist responses:

```json
{
  "id": "pl_default_queue_...",
  "name": "Play Queue",
  "is_default": true,
  "created_at": "...",
  "updated_at": "...",
  "items": []
}
```

`GET /api/podcast/playlists`:

- Ensures `Play Queue` exists for the current user.
- Returns `Play Queue` first, followed by user playlists by current sort order.

`GET /api/podcast/playlists/{playlist_id}`:

- Supports the default playlist like a normal playlist.

`PATCH /api/podcast/playlists/{playlist_id}`:

- Rejects renaming the default playlist with `400`.

`DELETE /api/podcast/playlists/{playlist_id}`:

- Rejects deleting the default playlist with `400`.

`POST /api/podcast/playlists/{playlist_id}/episodes/{episode_id}`:

- Supports adding to the default playlist.
- Keeps duplicate-add behavior idempotent.

`POST /api/podcast/play-queue/episodes/{episode_id}/play`:

- Ensures `Play Queue` exists.
- Removes the episode from its old `Play Queue` position if present.
- Appends it to the end.
- Trims old front items when the queue exceeds the max size.
- Returns the updated playlist so clients can rebuild queue playback.

`POST /api/podcast/session/start-v2`:

- Adds optional playback-context fields:

```json
{
  "episode_id": 42,
  "listening_mode": "normal",
  "playback_mode": "playlist",
  "playlist_id": "pl_default_queue_..."
}
```

- For `playback_mode=playlist`, backend verifies the playlist belongs to the user and contains the episode.
- For `playback_mode=single` or missing playback context, backend records single mode for normal podcast playback.
- Intensive playback remains outside playlist queue mode.

`GET /api/content/continue`:

- For podcast normal mode, includes queue metadata when active playback context is playlist mode.
- If active context is playlist mode and the current episode has no useful resume point but the playlist has a next episode, the continue item may target the next playlist episode.
- Queue-mode path should point to the playlist detail route with enough query state to rebuild the queue, for example `/podcast/playlist/{playlist_id}?resume_episode={episode_id}`.
- Single-mode path remains `/podcast/feed/{feed_id}?resume_episode={episode_id}`.

Recommended Continue fields for podcast items:

```json
{
  "playback_mode": "playlist",
  "playlist_id": "pl_default_queue_...",
  "playlist_name": "Play Queue",
  "next_episode_id": 43,
  "next_episode_title": "Next episode title"
}
```

Existing clients should tolerate missing fields until implementation updates both Web and Mobile.

## Web Design

Playlist list:

- Render `Play Queue` first.
- Show a small default/queue badge.
- Hide or disable delete for `isDefault` playlists.

Playlist detail:

- Hide or disable rename for `isDefault` playlists.
- Support `resume_episode` query param.
- When `resume_episode` exists, load playlist items, build `playbackQueue`, start playback on the target episode, then remove the query param with replace navigation.
- Existing manual row play remains queue mode.

Playlist picker:

- Show `Play Queue` first.
- The empty state should no longer tell users to create a playlist before adding; the default playlist always exists.

Podcast player context:

- Keep existing queue behavior for Web.
- Add queue context metadata alongside `playbackQueueRef`, for example `{ mode: "playlist", playlistId, playlistName }`.
- When starting a playlist queue, call session start with `playback_mode="playlist"` and `playlist_id`.
- When starting a single episode, call session start with `playback_mode="single"`.
- Route changes to `/nav` must not clear the in-memory queue.

Nav Continue card:

- Extend `ContinueApiItem` and `ContinueItem` types with optional playback mode fields.
- For podcast cards, derive action text and badge from `playback_mode`.
- Show `Next: <title>` when `next_episode_title` exists.

## Mobile Design

Playlist list:

- Render `Play Queue` first.
- Show a small default/queue badge.
- Hide or disable delete for `isDefault` playlists.

Playlist detail:

- Hide or disable rename for `isDefault` playlists.
- Support `resume_episode` query param.
- Build a full episode queue from `podcastApi.getEpisodesBatch` results.
- Starting playback from a playlist sets queue mode in `AudioService`, then opens the player route.

Mobile audio service:

- Add queue state to `AudioService`, or store queue state through `packages/store` if UI needs to read it.
- Queue item shape should include the full podcast episode object needed for native playback.
- `AudioService.playEpisode` should accept optional playback context:

```ts
type PodcastPlaybackContext =
  | { mode: "single" }
  | { mode: "playlist"; playlistId: string; playlistName?: string; queue: PodcastEpisode[] };
```

- On completion, if current context is playlist mode, play the next episode in the queue with start position `0`.
- If there is no next item, clear queue mode.
- Direct single playback sets context to `{ mode: "single" }` and clears queue state.

Mobile nav route mapping:

- Keep single-mode backend path mapping to `/podcast/player?episodeId=...&resume=1`.
- Add playlist-mode path support for `/podcast/playlist/{playlist_id}?resume_episode={episode_id}` if any special handling is needed; fallback routing may already preserve it, but tests should lock this down.

Mobile Nav Continue card:

- Extend `ContinueApiItem` and `ContinueItem` types with optional playback mode fields.
- Render queue/single signal in the Continue card footer.
- Use concise copy to fit the horizontal card layout.

## Edge Cases

- If the default playlist has no items and the user directly plays a feed episode, that episode is appended to `Play Queue` and starts as the last queue item.
- If a playlist item is removed while it is active, queue mode should skip missing items when rebuilding from the server.
- If the active playlist is deleted, backend continue should fall back to single mode or omit playlist metadata. The default playlist cannot be deleted.
- If an episode in the playlist no longer exists, playlist detail should prune it as Web already does.
- If the active queue reaches the end, clear queue context or leave a completed context with no next item; Continue should not promise autoplay when no next item exists.
- If a user explicitly adds an already-added episode to `Play Queue`, keep existing idempotent add behavior and show “Already in Play Queue”. Direct play is different: it moves the episode to the end.
- Intensive Listening does not use playlist queue mode.

## Testing Strategy

Backend:

- Unit tests for default playlist creation, sorting first, serialization with `is_default`, and rename/delete rejection.
- Unit tests for playback context upsert on session start.
- Unit tests for continue item metadata in single mode and playlist mode.
- Unit tests for next-episode selection when the current playlist episode is ended or not useful for resume.

Web:

- Utility tests for `isDefault` mapping.
- Playlist list/detail behavior tests for protected default playlist actions.
- Playlist detail test for `resume_episode` auto-start with queue context.
- Continue card builder tests for `SINGLE` vs `QUEUE` signal and next-episode subtitle.

Mobile:

- Utility tests for `isDefault` mapping.
- `AudioService` tests for queue autoplay and single playback clearing queue.
- Playlist detail behavior tests for starting playlist queue playback.
- Nav builder tests for queue/single Continue fields.
- Mobile route mapper test for playlist continue paths.

Verification commands:

- `uv run pytest tests/test_podcast_playlist_service_unit.py tests/test_podcast_playback_context_service_unit.py tests/test_content_continue_service_unit.py -v`
- `pnpm --filter @lumoralingo/web test src/utils/podcastPlaylists.test.ts src/views/navDashboard/continueItems.test.ts`
- `pnpm --filter @lumoralingo/web test:ui`
- `pnpm --filter @lumoralingo/mobile test src/utils/podcastPlaylists.test.ts src/services/AudioService.test.ts src/features/nav/navDashboardBuilders.test.ts`
- `pnpm --filter @lumoralingo/mobile run test:jest`
- `pnpm --filter @lumoralingo/web typecheck`
- `pnpm --filter @lumoralingo/mobile typecheck`

## Non-Goals

- No drag-and-drop reorder redesign.
- No cross-user shared playlists.
- No duplicate entries in `Play Queue` when direct-playing an episode already in the queue.
- No playlist queue support for Intensive Listening.
- No offline download queue semantics beyond existing episode playback/download behavior.
- No new visual redesign of the podcast hub beyond required default playlist and Continue signal affordances.

## Documentation Follow-Up After Implementation

After implementation and verification, update `docs/playbooks/podcast-system-runtime.md` so the stable memory contract says:

- Playlists are server-backed and include a protected default `Play Queue` playlist.
- Playlist playback records persistent playback context.
- `/api/content/continue` podcast items include single-vs-queue mode metadata.
- Web and Mobile playlist playback both autoplay the next queued episode.
