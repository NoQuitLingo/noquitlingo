# Podcast Playlists And Current Playback List Design

## Goal

Separate saved podcast playlists from the current podcast playback list so podcast playback feels predictable, lightweight, and aligned with the player instead of the playlist library.

The product is not customer-facing yet, so this design intentionally favors a clean refactor over compatibility with the current protected `Play Queue` implementation.

## Product North Star

When the learner starts a podcast, the app should answer one question clearly:

> What podcast source am I listening from, and what comes next?

The answer belongs in the player, not in the Podcast playlist tab.

## Vocabulary

### Podcast Playlist

A user-created saved collection of podcast episodes.

Product rules:

- It is created, renamed, deleted, and managed by the user.
- It appears in the Podcast `Playlists` tab.
- It is a destination in `Add to playlist`.
- It can be played in order or shuffled.
- It is not the same thing as the current playback list.

### Current Podcast Playback List

The player-owned list that explains the current episode and upcoming episodes.

Product rules:

- It is always accessed from playback surfaces, such as the mini/floating player and the full podcast player.
- It does not appear as a Podcast tab item.
- It is not a user playlist and cannot be renamed or deleted.
- It is generated from the active playback source.
- It can be ordered or shuffled within that source.

Preferred user-facing labels:

- Button: `Current List`
- Expanded panel title: `Current Podcast List`
- Source line: `From <source name>`
- Order toggle: `In order` / `Shuffle`

Avoid user-facing `Play Queue` for the target product. It sounds like a saved library object and recreates the previous confusion.

### Playback Source Context

The source that generated the current podcast playback list.

V1 source types:

- `channel`: a podcast feed/channel.
- `playlist`: a user-created podcast playlist.
- `single`: a standalone episode when source context is unavailable.

Future source types may include `favorites`, `downloads`, or `search`, but they are not required for v1.

## Product Contract

### Podcast Tabs

- The Podcast `Playlists` tab shows user-created playlists only.
- If the user has not created playlists, the tab shows a real empty state.
- The current podcast playback list is not shown in Podcast tabs.
- A protected default playlist must not appear as a normal playlist.

### Add To Playlist

- `Add to playlist` shows user-created playlists only.
- It must not show the current podcast playback list.
- It must not show the legacy/default `Play Queue`.
- If no user-created playlist exists, the modal should guide the user to create one.

### Channel Episode Playback

When the learner taps an episode in a podcast channel/feed:

- Playback starts immediately.
- The playback source context becomes the channel.
- The current episode is the tapped episode.
- The current podcast playback list continues through the channel in the same visible/source order from the tapped item forward.
- If only part of the channel is loaded, the player may show known upcoming items first and fetch more lazily.
- Direct playback must not block on current-list hydration.
- Direct playback must not append the episode to a default playlist.

Ordering rule:

- Use the source order the learner is currently using.
- Do not force global newest-first or oldest-first behavior.
- If the feed screen is filtered or sorted, persist enough context to continue that order when possible.
- Current-list previews should be paginated or explicitly capped. If v1 only returns a capped preview, the UI must present it as a preview and must not imply the whole source is loaded.

### User Playlist Playback

When the learner plays a user playlist:

- The playback source context becomes that playlist.
- `Play` starts from the first item or the selected item, depending on the entry point.
- Tapping an episode inside the playlist starts from that episode and continues within the playlist.
- Playlist playback should open or update the player, not turn playlist detail into an auto-play side-effect page.

### Shuffle

Shuffle is an order mode for the current playback source.

Rules:

- Channel shuffle picks episodes from the active channel source.
- Playlist shuffle picks episodes from the user playlist.
- Turning shuffle on should preserve the current episode and reshuffle upcoming episodes.
- Turning shuffle off should return to source order from the current episode when possible.
- For v1, do not exclude completed/listened episodes by default. If learning-aware shuffle is needed later, add explicit modes rather than changing `Shuffle` semantics.

### Continue Learning

Continue should resume the player from persisted source context.

Rules:

- Continue should not route through playlist detail to trigger playback as a side effect.
- Continue for normal podcast playback should open the podcast player and restore the active source context.
- Continue card copy should distinguish channel/playlist/single context when compactly useful.
- Continue should not promise upcoming playback when no valid next episode exists.

### Intensive Listening

Intensive Listening remains transcript-backed and episode-focused unless a separate source-based intensive flow is explicitly designed.

Normal podcast playback source context must not accidentally force Intensive Listening into playlist/current-list behavior.

## Mobile UI Design

### Floating Or Mini Player

Add a compact button/icon to open the current podcast playback list.

Recommended shape:

- A small list icon button near the mini player controls.
- Optional text when space allows: `Current List`.
- It should be visible only when a podcast is active.

### Full Podcast Player

Add a compact source/list affordance to the existing player detail page.

Recommended copy:

- `From All Ears English`
- `Current List · 12 episodes`

Placement:

- Near the progress/actions area or immediately below the title/artwork stage.
- It should use the existing rounded pill/button visual language.
- It should not compete with the main play button.

### Current Podcast List Panel

Open as a bottom sheet on Mobile.

Panel structure:

- Title: `Current Podcast List`
- Source line: `From <channel or playlist name>`
- Toggle: `In order` / `Shuffle`
- List of current and upcoming episodes.
- Current episode is highlighted.
- Row tap plays that episode within the same source context.

V1 row content:

- artwork thumbnail if available;
- episode title;
- source/channel title when useful;
- duration/progress if already available.

Do not show always-visible reorder/delete controls in this panel for v1.

## Web UI Design

Web should share the same semantics as Mobile.

Minimum v1 parity:

- Hide the default/protected queue from user playlist lists.
- Exclude it from add-to-playlist dialogs.
- Direct channel playback uses channel source context.
- Playlist playback uses playlist source context.
- Continue opens/resumes the player context directly.

Web may initially expose a simpler current-list UI than Mobile, but playback meaning must not diverge across platforms.

If Web does not ship a full current-list panel in v1, it must still show the active podcast source context in the player surface and avoid putting the current podcast playback list in playlist tabs.

## Backend Product Shape

The backend should own playback source context. The client may cache previews, but it should not be the long-term authority for a static upcoming-list snapshot.

Target context fields:

```text
user_id
source_type        channel | playlist | single
source_id          feed id, playlist id, or episode id for single
current_episode_id
order_mode         ordered | shuffle
order_seed         optional stable shuffle seed
source_order       optional source sort/filter descriptor
updated_at
```

The backend should be able to answer:

- What source is the learner currently playing from?
- What is the current episode?
- What are the next N episodes?
- What is the next episode after completion?
- What happens when order mode switches between ordered and shuffle?
- What cursor or next-page token should the client use to request more current-list preview rows?

The backend does not need to materialize thousands of queue rows for channel sources.

## API Direction

Exact route names can be decided during implementation, but the product requires these capabilities:

- Start/update source context for normal podcast playback.
- Fetch current podcast playback list preview.
- Resolve next episode for completion.
- Switch current context between ordered and shuffle.
- Keep user playlist CRUD separate from current playback list endpoints.

Existing v2 podcast session start can continue recording playback context, but its context payload should evolve from `playback_mode=playlist` to source context semantics.

## Migration Direction

Because the product is not customer-facing, favor clean replacement over preserving the old user-facing `Play Queue` behavior.

Recommended migration:

- Stop exposing the default `Play Queue` in clients.
- Stop creating it as part of normal playlist listing, or filter it from all user surfaces until removed.
- Stop using `appendEpisodeToPlayQueueForPlay` for direct playback.
- Retire or internalize any direct-play default-queue route/API helper so clients cannot accidentally reintroduce the old behavior.
- Evolve or replace `podcast_playback_contexts` so it stores source context.
- Keep existing user-created playlist data.
- If legacy default playlist rows exist locally, ignore or migrate them out of user playlist responses.

## Non-Goals For V1

- Manual current-list reorder.
- Remove item from current playback list.
- `Play Next`.
- `Add to current list`.
- Drag handles.
- Learning-aware shuffle.
- Separate current-list library page.
- Current playback list inside Podcast tabs.
- Current playback list as an add-to-playlist target.
- Blocking audio startup on source/list hydration.

## Risks And Open Decisions

- Channel pagination can make full-source shuffle expensive; v1 may need lazy source-backed resolution.
- Filtered channel views need enough context to avoid surprising next-episode behavior.
- Offline playback should degrade to single-episode or downloaded-source behavior when upcoming items are unavailable.
- Continue and analytics must record source context consistently to avoid misleading study history.
- Web and Mobile should align on playback semantics even if Mobile gets the richer current-list panel first.

## Success Criteria

- A user can explain the system as: playlists are saved collections; the player shows the current podcast list.
- Tapping a channel episode starts immediately and continues through that channel.
- Tapping a playlist episode continues through that playlist.
- Add-to-playlist never shows current playback state.
- Continue resumes the player without hidden navigation side effects.
- The old user-visible `Play Queue` concept is gone.
