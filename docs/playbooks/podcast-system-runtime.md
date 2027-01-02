---
name: Podcast System Runtime
description: Use when modifying podcast favorites, feed detail behavior, playlists, background playback guardrails, or AI transcription and intensive listening contracts.
---

# Podcast System Runtime

Podcast artwork responses use byte-derived SHA-256 ETags and weak
`If-None-Match` comparison. Unavailable artwork and temporary feed-cover
fallbacks remain `no-store`; a fallback is never promoted to an episode cover.
Origin validation is independent of LRU access, bounded to four concurrent
refreshes, and shared per key without holding a DB session. Refresh failure keeps
existing bytes usable but does not renew freshness. Episode requests admit that
bounded refresh without waiting, then return existing episode bytes or a cached
feed cover immediately. A feed fallback remains `no-store` without an episode
ETag or retention metadata. When neither is cached, the request can join the
episode generation only until the original five-second deadline, then retain the
existing feed redirect/404 behavior. No database connection spans origin work;
feed and discovery callers still wait for generation by default. A refresh also
rechecks newly published cache/failure state before downloading, so a completed
concurrent refresh can be reused. See
[Client Read Cache](client-read-cache.md) for client media limits and lifecycle.

> **When to use:** Changing Podcast subscription, favorite, playback, or transcription behavior, or diagnosing Web/Mobile parity.

## Overview

- Podcast system supports offline playback with PWA Cache API and episode state tracking (resume position, finished status).
- PWA Service Worker owns the application shell, not implicit account data or
  audio copies. Business JSON goes through explicit client read resources;
  `offline.ts` retains account/backend-scoped downloaded audio and exposes Blob
  URLs for playback/seek. Do not cache every `/api/podcast/episode/` route as
  audio or persist arbitrary `206` slices as a whole episode. SW activation
  retires only the exact legacy unscoped `podcast-api-cache`, `images-cache` and
  `podcast-audio-cache` names; never delete `podcast-audio-cache::<scope>` downloads.

## Public audio transport

External podcast playback and downloads require HTTPS in every client and build
profile. Check publisher metadata before a remote request; local files and
runtime-owned backend addresses use their existing source resolvers. Server audio
mode applies the same rule to its publisher leg, including each redirect and
normalized tracking target. Keep shared RSS/artwork/audiobook URL policies separate.

The client reason is `insecure_audio_source`; the backend error envelope uses
`podcast.audio.insecure` with `retryable: false`. Backend media failures also expose
`X-Podcast-Error-Code: insecure_audio_source`, including bodyless HEAD responses.
Desktop sends the reason against an opaque media capability; Media3 preserves
explicit native cleartext errors and the backend header. Generic browser fetch
or media errors do not establish an insecure connection and retain generic copy.
Do not add playback HEAD probes or historical HTTP-download migration logic.

The audio config plugin removes global iOS ATS exemptions, retains local
networking, and disables global Android cleartext in preview and production.
Native policy changes require rebuilding the app; OTA JavaScript is insufficient.

## Favorites and playlists

Migrated clients use the shared `localData/features/podcastLists.ts` owner for
saved membership, playlists and ordered edits. Each accepted edit commits its
projection and journal entry together. `/api/podcast/local-list-command` replays
allowlisted domain commands with an exact transactional operation receipt;
relative move is applied once even if its response is lost. Local acceptance is
not a server acknowledgment. Older endpoints remain available for older clients.
Audio transfers and progress keep their existing owners. Legacy unscoped playlist
files are recovery material and cannot be silently imported into an active account.

Resume cursors and downloaded audio are business-owned offline data, not
disposable feed previews. The backend owns cross-device progress; Desktop
Local-Only progress continues through the Python sidecar.

- `packages/shared/src/localData/features/podcastPlayback.ts` owns playback
  eligibility and resume decisions for Android, iOS, Web and Desktop. Clients
  verify file ownership, read their scoped cursors and drive the audio engine.
  Prefer verified local bytes. In direct mode a matching stored episode can
  supply a reusable HTTPS publisher URL; a display row, expired grant or old
  download address cannot. New downloads still require current metadata.
- Do not wait for remote progress, session calls or queue discovery before
  starting eligible media. A newer observation can inform the initial seek,
  not move a running player. Enrich the queue without replacing the current
  item. Selecting an episode resumes it; “Play from top” explicitly starts
  the first episode at zero.

- IndexedDB `podcast_progress_db` v2 keys progress by full backend/account (or
  Local Profile) scope plus episode ID. Missing identity fails closed. Legacy
  unscoped positions remain recovery material and are never auto-assigned.
- Browser downloads use the same credential-free full runtime scope for the
  Cache API container, download-list index, clip outbox, and episode-ID audio key.
  Never reconstruct these identities from JWT subjects or origin-only hashes;
  backend deployment paths and saved account profile IDs must remain distinct.
  Provider URLs are transport inputs, not persistent identity.
- Desktop v2 indexes validate the full runtime scope; SHA-256 scope digests
  isolate filenames. A filename prefix alone never proves ownership.
- Capture the scope and `authService.captureRuntimeGuard()` before asynchronous
  storage, file, or network waits. This fences A→B→A changes without moving an
  already-started transaction to another account.
- Hydrate the desktop disk index before the first mutation, then treat the valid
  renderer-local index as the current write-through state. Serialize disk writes;
  older disk data must not roll back local changes after a failed save. Save
  failures remain errors, and the next successful mutation persists the full map.
  Removal failure retains the index for retry; clear removes only captured records.
  For repaired downloads remove retained sources before the indexed playback file;
  deletion of an already-missing approved file is idempotent, but access errors
  remain failures. Partial cleanup must not strand an undeletable index.
- File-stat `null` means unavailable/denied, not deleted. Only a confirmed missing
  or invalid file may be pruned; transient I/O failures must retain links for retry.
  Desktop IPC must not collapse denied roots or access errors into `exists: false`.
- Directory discovery accepts only current-scope filenames and validates current
  episode metadata. Validate all same-ID candidates before choosing the newest
  matching filename; newer repaired or other-backend siblings must not hide a
  valid original. Unscoped files and old indexes are never automatically claimed.
- Existing non-owned links in a v2 index remain playable; removal retains the
  linked file, and playback/stat metadata refresh must preserve that ownership.
  There is no user-facing legacy audio linking or startup migration. Pre-release
  data repair is an explicit developer maintenance task, not a Settings feature.
- Pending tasks and tray projections use the same full scope. Obsolete runtime
  results are discarded, not reported as download failures.
- Clearing disposable read caches never deletes progress indexes or downloads.

- Mobile Discovery previews can add or remove individual Favorites without
  subscribing. On save, retain only the chosen episode and its feed metadata so
  the Favorites list can display the item before replay; the preview itself stays
  temporary and does not acquire a local feed page.
- Data model: `PodcastFavoriteEpisode` (`podcast_favorite_episodes`).
- APIs: `GET /api/podcast/favorites`, `GET /api/podcast/favorites/ids`, `POST /api/podcast/episode/{id}/favorite`, `DELETE /api/podcast/episode/{id}/favorite`.
- Web usage: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`.
- Mobile usage: `apps/mobile/app/podcast/favorites.tsx`, `apps/mobile/app/(tabs)/podcast.tsx`, `apps/mobile/src/components/podcast/PodcastDetailView.tsx`.

## Backend Router Composition

- Composition entry: `app/api/routers/content_interfaces/podcast.py` (`/api/podcast`).
- Feed/favorites/opml/image: `podcast_feed_routes.py`.
- Session/sync/device: `podcast_session_routes.py`.
- Download proxy: `podcast_download_routes.py`.
- Transcription trigger/background task: `podcast_transcription_routes.py`.

## Feed Detail and Continue Contracts

- `GET /api/podcast/feed/{feed_id}` supports optional `q` for server-side title filtering.
- Web feed detail uses `q` for paginated filter consistency.
- Target source-context contract: normal podcast Continue should open/resume the podcast player directly and restore the active podcast source context; avoid routing through playlist detail only to trigger playback as a side effect.

## Library Rendering

- The mobile subscription grid is two-column, so `FlatList` initial and batch limits count rows, not individual covers. Start with three rows (six cards), add one row per batch, and retain a bounded window without slicing the subscription data. Later feeds must remain reachable by scrolling.
- Keep `LibraryFeedCardBody` memoized and route changing navigation/unsubscribe closures through the existing committed-event callbacks. Continue Listening restoration and other nonvisual parent updates must not redraw unchanged card artwork; metadata, theme, locale and action availability still update normally. Do not change image admission, cache policy or native-display reveal semantics to mask excessive list work.

- Continue Listening uses the production `PodcastHomeContinueRail` horizontal gesture-handler FlatList, not an eager map. Seed roughly one viewport, add one card per batch, and retain a bounded window without truncating history. Native cell measurements own exact offsets. Memoized cards keep latest committed actions; dragging at either rail edge must stay in Library, while taps still open the selected episode.
- Continue Listening preserves the original episode artwork in both themes.
  Confine progress styling to the bottom track; a full-cover action tint
  turns light gray in dark mode and washes out the image.

## Download Presentation

- Mobile saved-download and favorite episode rows share the presentation in `PodcastHomeSurfaces.tsx`: 80-point artwork with a corner playback badge, a two-line title, secondary metadata, and unboxed actions below the copy. Downloads retain file size, duration, and confirmed removal. Finished downloads use only a slightly muted title, without a completion check, `Completed` text, or strikethrough; artwork and playback controls stay unchanged. Listening progress remains saved, and the title action exposes completion to accessibility services. The screen and Storybook use the same downloaded-row component.
- Mobile feed rows omit the repeated `Completed` metadata only in a settled Finished filter. Mixed lists and retained rows during filter updates keep that status; download progress, errors, paused/offline states, and transcript status remain independent.
- Mobile Downloads/Favorites can hand the full player an opaque, episode-bound artwork preview token. The hint contains no image bytes or local file URI and never travels as an artwork URL in route parameters. The player acquires its own currently admitted warm cover lease; missing, expired or transient/no-store previews use the ordinary artwork path. Keep the preview image mounted beneath a transparent large-image layer, with no source swap or fade. Only a known thumbnail variant of the same episode artwork upgrades automatically; feed/publisher covers remain the selected presentation for that visit. Cache clearing, denial and account/epoch changes still withdraw the preview and fence late completions. This path does not prefetch a cover collection or gate audio startup.
- Web/Desktop and Mobile episode rows use an empty open book before transcription and an open book with text when the transcript is ready. Download status is independent: use a down arrow over the tray before download and a semantic-success check over the same tray for saved audio. Keep the cloud for offline navigation and connectivity, and preserve the existing scope-specific removal behavior.
- Pending/active/failed tasks use a compact two-line row with 32px artwork, a 56px minimum row, and 44px action targets. Retry is an unboxed 16px glyph. Keep tasks in the same scrolling list as saved episodes, not a separate task-center panel.
- Failed rows show safe localized status without stale progress or provider errors. Retry restarts the transfer; cancel dismisses the failed task even after its controller has been released and must not delete saved audio. Web presentation accepts a 0–1 progress fraction; its download manager stores 0–100 percentages. Do not invent paused/pending runtime support on clients that do not provide it.

## Podcast Discovery Contract

- Mobile's horizontal discovery category strip must opt into native nested scrolling so it owns its gesture rather than changing the outer Podcast tab. Keep page swipes available outside the strip.
- Automatic trending loads belong to the results area, not the search-submit button. Mobile Trending and categories use account-scoped `podcast-catalog` reads: fresh for five minutes and restorable for up to seven days, subject to authentication and eviction. Show eligible cached data while refreshing stale data; retain it on transport failure and withdraw it on denial or account change. Keyword search results remain in memory only. The shared `useTrendingPodcasts` hook used by Web still retains its process-only Query for thirty minutes after detachment.
- Mobile's visible observers load Favorites for Favorites/Downloads, validate Playlists for its tab or picker, and load recent history for Library. Playlist membership and cover metadata restore from disk while hidden, including offline; these cache-only reads never validate online or import legacy playlists. Mounted neighboring playlist cards also restore only cached image files until selected. A hidden disk miss/timeout stays pending, not successfully empty; it must not block the hub's background warmer. Membership and cover metadata get one bounded idle disk-only retry after an unavailable hidden read, including offline; retirement/selection cancels it, and successful warming supersedes it. Do not turn this into polling or a network retry loop. Once foreground loads settle, the focused hub prewarms hidden Favorites, Playlists, recent history, and default Discovery metadata serially. The playlist read owner publishes the prewarm result into its admission/version-fenced display snapshot, recovering an earlier hidden restoration timeout without waiting for tab selection. `ClientReadCache.prefetch` still waits for foreground work and its actual persistence attempt before the scheduler advances; no hidden Query observers or image-network fan-out are enabled. Tab/picker changes, route/app blur, connectivity loss, account transitions and denials cancel pending warming. Selecting a restored tab validates its metadata/images normally without clearing held data or file leases. Visible online data is not a persistence acknowledgment; follow the retained-fixture checks in `client-read-cache.md` when verifying a development-client restart.
- Persist only safe Podcast display metadata, never discovery thumbnail capabilities or signed media URLs; artwork and downloaded audio keep their separate owners. Playback resolves live metadata or an existing download in the active account, and a new download resolves live metadata. Playlist pruning requires a successfully validated live episode batch, never an incomplete offline snapshot.
- Discovery endpoints (`/api/podcast/search`, `/trending`, and `/categories`) expose provider-neutral models. Clients use the returned `rss_url` as the actionable identity and do not choose a discovery provider.
- `PODCAST_DISCOVERY_ENABLED_PROVIDERS` is the only provider-selection setting. Search concurrently queries every listed provider and deduplicates by normalized RSS URL; there is no account-level provider preference or settings UI.
- English filtering and explicit-content filtering are backend policy decisions. Podcast Index credentials and request signing stay on the server, and search terms must not appear in logs or metric labels.
- Apple chart snapshots remain Apple-specific. Trending is not aggregated: Apple is preferred when enabled, with the next enabled provider used only after an eligible technical failure. Podcast Index responses use the discovery service cache and are not written into the Apple snapshot.
- `app/services/content/podcast/discovery/metrics.py` is an internal, exporter-neutral process-local metrics sink. Labels are bounded provider/operation/status values only; URLs, queries, user IDs, exception text, and response bodies are excluded.
- Discovery only supplies podcast metadata and RSS URLs. Episode subscription, playback, progress, and the existing server-generated AI transcript fields keep their existing contracts. Product category slugs are mapped inside each provider adapter, so Apple/Podcast Index aggregation does not change Web/Mobile category values.

Configuration details and URL-fetch boundaries live in [Environment Configuration](environment-configuration.md).

## Podcast RSS and outbound URL safety

- RSS, Podcasting 2.0 chapter documents, and artwork use normal hostname transport so operating-system routing remains authoritative. They validate HTTP/HTTPS URL structure, credentials, literal unsafe destinations, and every redirect while retaining request-specific timeout and byte limits. Artwork additionally validates image MIME and decoded bytes. These paths do not pre-resolve hostname destinations for IP classification.
- Backend audio proxy/download requests retain the strict shared URL policy: non-public DNS answers are blocked unless explicitly covered by the backend-only `PODCAST_TRUSTED_DNS_CIDRS` JSON array (default `[]`) or the existing trusted-proxy fake-IP exception. CIDRs never allow unsafe literal URLs or override loopback/link-local/metadata/multicast/unspecified blocks. Redirects are checked hop by hop, and the approved DNS answer is used for the connection while the logical hostname remains in HTTP `Host` and TLS SNI. Trusted DNS ranges are an operator trust decision for system/TUN routing, not a guarantee about the destination behind that routing; see [Environment Configuration](environment-configuration.md).
- Podcast HTTP clients reuse one process-level TLS verification context. On Windows, rebuilding the CA context per artwork or media request can block the event loop for more than a second; do not move default context construction back into request-time client creation.
- `PODCAST_ALLOW_PRIVATE_FEED_URLS=true` remains a self-host-only opt-in for operator-supplied literal-private or local-host RSS/chapter URLs; discovery and artwork requests remain public-network-only.
- The backend extracts Podcasting 2.0 `podcast:chapters` references, fetches chapter JSON through the same system-hostname/redirect-validated feed boundary, and persists normalized entries in `PodcastEpisode.chapters`. Documents are bounded to an internal 2 MiB limit, structurally validated, cached in memory (including short negative caching), and fetched only for missing data or a changed source URL. Chapter UI/UX remains deferred.
- Publisher transcript bodies are still not fetched. Existing episode `transcript_text`, `transcript_segments`, and `transcript_status` remain the AI transcription contract.

## First Episode Import

- `POST /api/podcast/subscribe` acknowledges durable membership and queues any new feed in the same transaction. It does not fetch the publisher. Mobile onboarding and discovery and Web/Desktop discovery handle each save independently; the confirmation check follows the server acknowledgment, and onboarding completion does not wait for either save or import.
- `FeedResponse.episode_import_status` distinguishes `pending`, `failed`, and `ready`. A valid feed with zero episodes is `ready`. A failed import retains the subscription; the show offers Retry via `POST /api/podcast/feed/{feed_id}/episode-import/retry` for subscribers. An already-pending import is not restarted by Retry.
- Subscribe and Retry wake the same importer after committing pending work. It starts up to two first imports at a time, picks up the next pending feed as a slot frees, and waits for a signal when idle instead of polling. The database owns first-import intent and the expiring claim per shared feed, not per subscriber; only the claim owner can commit the initial episodes and mark the feed ready.
- The importer recovers pending work on backend startup or managed deployment handoff, waiting until any outstanding claim expires. It works independently of periodic refresh and the phone app. Desktop Local-Only stops importing when its sidecar stops and resumes pending work on restart.
- Pending show detail revalidates through the existing scoped read owner while visible. The client never downloads RSS. Preview and OPML may still fetch a previously unknown feed synchronously, but reuse an existing pending or failed feed. Manual and scheduled refresh do not compete with its first import.

## Subscribed Feed Auto-Refresh

Phase 1 of the memory-bounded refresh design is active:

- Backend startup still schedules the refresher in the API process when `PODCAST_AUTO_REFRESH_ENABLED=true`. The dedicated worker, distributed schedule, conditional validators, and parser process remain later phases and must not be assumed to exist yet.
- Default cadence remains 12 hours via `PODCAST_AUTO_REFRESH_INTERVAL_SECONDS=43200`; first run delay defaults to `PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS=300`.
- These three settings are the complete auto-refresh tuning surface. RSS body, elapsed-time, and database batch guardrails are intentionally internal until production measurements justify exposing them.
- `PodcastFeedRefreshRunner` discovers scalar IDs for shared feeds that have a subscription and whose `last_fetched_at` is stale. Discovery closes before feed work begins.
- Every feed gets separate source-read and reconcile sessions. Network fetch and `feedparser` execution happen without an open row transaction; reconciliation locks and rechecks the feed only after parsing.
- RSS transport streams bounded bytes (currently a fixed internal 32 MiB ceiling) and passes bytes—not `response.text`—to `feedparser` in a worker thread. Phase 1 threads avoid event-loop CPU blocking but are not a memory-reclamation boundary.
- Reconciliation deduplicates incoming GUIDs and queries them in fixed batches of 400 with `load_only`. It never selects Episode description or transcript columns, preserves existing transcript/description values, and derives `episode_count` with an explicit `COUNT(*)` after inserts.
- One bounded HTTP client is reused for a scheduled run. Work yields between database batches and feeds; one feed failure or lock contention does not stop later feeds.
- Manual refresh uses the same bounded one-feed runner. Its subscription check runs in a short runner-owned session that closes before network/parser work; the request-scoped API session does not span the refresh.
- A cancelled reconcile explicitly rolls back. An oversized, malformed, timed-out, or failed feed preserves its previous successful state.

Focused verification:

```powershell
uv run pytest tests/test_podcast_chapter_service_unit.py tests/test_podcast_feed_fetch_unit.py tests/test_podcast_feed_refresh_runner_unit.py tests/test_podcast_feed_service_unit.py tests/test_podcast_feed_routes_unit.py -q
uv run python scripts/benchmark_podcast_feed_refresh.py --assert-budgets
```

## Progress Authority

- Authoritative podcast progress lives in `podcast_episode_progress` (`PodcastEpisodeProgress`), keyed by `(user_id, episode_id)`.
- `position_seconds` is the only saved playback position. It controls resume and visible progress bars and may move backward when the learner rewinds, restarts, or replays a completed episode.
- Compare observation timestamps, not distances, request completion times or pending status. A newer rewind wins, including a paused seek. A legacy device scalar is a fallback only; an untimed display preview is not a cursor. Home Resume reuses a matching paused player. iOS normal playback journals the native cursor separately from v3 listening time.
- Periodic iOS cursor writes do not fan out into Library or statistics refreshes.
  After acknowledgement, the next ordinary Home Continue or Podcast Recently
  Played read revalidates its own snapshot. Pause, seek and finish keep the
  existing mutation notifications; listening-time reporting is independent.
- `is_finished` is independent and sticky after completion; a completed episode can later show a low `position_seconds` replay progress bar while still displaying completed status.
- Completion must be explicit from native playback completion or an active-playing fallback once no more than five seconds remain; ordinary pause/error position sync must not infer `is_finished` solely from being within that threshold.
- Mobile v2 session snapshots should include native `duration_seconds` when known; backend progress duration may increase from client-observed duration so stale RSS/enclosure durations do not make progress look complete too early.
- Android Media3 background completion can occur while RN JS is suspended or after the JS listening session has ended. Foreground/checkpoint reconciliation must replay native progress snapshots and Media3 playback ledger independently of `sessionId`; only heartbeat/session sync is gated by an active session token.
- When native activity tracking is available, regular foreground status reconciliation drains current-scope activity through the shared journal on the existing five-second ledger cadence. Pause/completion bypasses that cadence so the final interval does not wait for an app background event. Native interval acknowledgement follows the durable journal commit; server acknowledgement remains a separate upload result.
- Mobile player UI state must be reconciled from native completion facts: after `playlist_ended` or completed native facts, clear loading/buffering state and advance stale JS current-episode state to the native final item when possible.
- Continue/recently-played surfaces should include completed episodes replayed to a mid-track position and exclude only rows with no useful resume point (`position_seconds <= 5` or `position_seconds >= duration_seconds - 3`).
- Podcast read paths should derive resume, finished state, and completion UI from `PodcastEpisodeProgress`; do not restore podcast progress authority through `content_progress_cursors`, `user_episode_states`, or high-water/furthest progress fields.
- `content_progress_cursors` remains the shared cursor for EPUB/audiobook only; `user_episode_states` is no longer a podcast runtime table.

## Performance Aggregation Contracts

- `GET /api/performance/study-time` includes `podcast_channels` (Top 10 by study seconds with channel `image_url`).
- Podcast daily study time lives in the shared `content_activity_daily` aggregate:
  - `source_type='podcast'`
  - `source_id='<episode_id>'`
  - `mode='podcast_normal'|'podcast_intensive'`
  - `local_date` is derived from the IANA timezone frozen on the listening session.
- Overall, daily, and top-channel Podcast totals read from `content_activity_daily`; channel ranking joins its episode `source_id` to `podcast_episodes -> podcast_feeds`. Preserve exact equality with `CAST(podcast_episodes.id AS VARCHAR)`: zero padding, signs, whitespace, prefixed IDs and overflow strings must not become episode matches. Unmatched activity remains in overall totals.
- Alembic `c37db45fa789` / Local-Only revision 35 adds `idx_podcast_episode_activity_identity` for that text expression, with `feed_id` included on PostgreSQL. The migration analyzes the episode table so the planner has expression statistics. The integer primary key remains authoritative.
- Immutable statistics acquisition skips the three unused top-channel rankings for its 365/84/30-day daily windows. The public daily-study helper still includes rankings by default. Snapshot daily feeds use one ordered grouped query, streamed and persisted in batches of 200 within the existing repeatable database view; do not repeat the full join for each output page or merge the distinct timestamp window boundaries.
- The former `podcast_listening_deltas` heartbeat ledger is retired. Migration `e9a4c7d2b6f1` verifies v2 session/delta totals, splits historical v2 intervals across session-local midnight, backfills v1 and v2 history, verifies the aggregate total, and only then drops the ledger.
- `podcast_listening_sessions.listening_mode` still tags `normal` vs `intensive`; API totals remain unified under `podcast` while detailed rows retain the split.

## Session Tracking V2 Contracts

- V2 endpoints:
  - `POST /api/podcast/session/start-v2`
  - `POST /api/podcast/session/ingest-v2`
  - `POST /api/podcast/session/end-v2`
- Start request includes the client-detected IANA `timezone`; omitted values default to `UTC` for old clients. Never derive it from the server or container timezone.
- Start response provides `session_id`, `session_token`, `tracking_version=2`.
- Ingest/end payload uses ordered snapshots: `session_id`, `session_token`, `seq`, `client_ts_ms`, `position_seconds`, `playback_rate`, `is_playing`, `reason`, optional `is_finished`.
- Server-side rules:
  - `seq` must be strictly increasing per session.
  - duplicate/out-of-order (`seq <= last_seq`) are safe no-op and must never reduce totals.
  - committed study time is derived from elapsed clock delta when the previous snapshot was study-active, then upserted into `content_activity_daily` in the same transaction as the session and progress update.
  - an interval crossing local midnight is split between both local dates before the aggregate upserts.
  - zero-second snapshots update session/progress state but do not create an activity row.
  - intensive mode can mark a snapshot as active through bounded transcript interaction windows (`is_interacting`) even when audio is paused.
  - `podcast_listening_sessions.total_active_seconds` is monotonic committed total.
- Beacon/background updates (`hidden` / `pagehide`) must include valid `session_token`.
- Session heartbeats run every 15 seconds. The independent resume-position sync remains every 5 seconds and does not write study activity.

PostgreSQL migration verification is opt-in and must target an isolated test or rehearsal database:

```powershell
$env:NOQUITLINGO_TEST_POSTGRES_URL = "postgresql://.../noquitlingo_rehearsal"
uv run pytest tests/integration/test_podcast_daily_activity_migration_postgres.py -m integration -v
```

```mermaid
flowchart LR
  C[Web / Mobile player] -->|start + device IANA timezone| S[Podcast session]
  C -->|immediate events + 15 s heartbeat| I[Ordered snapshot ingest]
  I -->|row lock + seq check| S
  I -->|split at session-local midnight| D[content_activity_daily]
  I -->|same transaction| P[podcast_episode_progress]
  D --> A[Overall / daily / channel stats]
```

## Web Tracker Contract

- Shared tracker: `apps/web/src/context/podcast/PodcastSessionTracker.ts`.
- Both normal mode (`PodcastContext.tsx`) and intensive mode (`UnifiedPlayerView.tsx`) must use this tracker; avoid separate active-time implementations.
- Trigger points to preserve:
  - one immediate active snapshot when playback starts/resumes
  - a 15-second periodic heartbeat while playing
  - a 15-second periodic heartbeat while intensive transcript interaction is still active
  - pause
  - `visibilitychange` hidden
  - `pagehide` / `beforeunload`
  - final end flush
- Performance UI semantics are committed-only: do not merge client-estimated podcast study seconds into dashboard totals.

## Playlists, Current Podcast List, and Downloads

- Target product contract: user-created podcast playlists are saved collections; the current podcast playback list is player-owned and must not appear as a playlist in Podcast tabs.
- Podcast playlists synchronize per account with `podcast_playlists`, `podcast_playlist_items` and `/api/podcast/playlists*`. Web/Mobile use the shared `features/podcastLists.ts` records and typed local commands; their mutation and replay intent commit together. Legacy local playlist stores are only one-time import sources.
- User-facing `Play Queue` is superseded. If legacy/default queue rows still exist during migration, clients should hide them from playlist lists and add-to-playlist surfaces.
- Direct normal podcast playback should start immediately and set source context to the current channel/feed when available; it should not block on current-list/source-context hydration or append to a default playlist before audio starts.
- Playlist playback should set source context to the selected user playlist; tapping an item in a playlist should continue within that playlist context.
- Current podcast playback list UI belongs in player surfaces (mini/floating player and full podcast player) through a `Current List` / `Current Podcast List` affordance, not in the Podcast tab set.
- Source context should distinguish `channel`, `playlist`, and `single`, and should carry order mode (`ordered` / `shuffle`) for current-list and completion behavior.
- Completion should resolve the next episode from source context rather than a long-lived static client-side upcoming-list snapshot.
- Add-to-playlist should target user-created playlists only; it should not include the current podcast playback list.
- Routes for saved playlists remain `/podcast/playlists` and `/podcast/playlist/:playlistId`.
- Playlist detail uses saved episode records and acquires missing metadata separately. A failed or partial episode-batch read must not remove membership; only the list owner's authoritative snapshot or an explicit command changes the collection.
- Downloads badge source of truth is `PodcastContext.offlineEpisodes` (not direct `localStorage.offline_episodes`).
- Podcast surfaces that render many artwork URLs must use `PodcastArtworkImage`. Visibility admits cold work; the global three-request window bounds actual fetches and direct image fallbacks, not cache lookup or component mounting. Warm/disk covers must never wait behind slow publisher requests. Keep artwork low-priority so cold misses cannot occupy every HTTP/1.1 connection and block navigation-critical API requests.
- Favorites project the same structured episode/feed artwork as Library and episode-batch responses. A favorite must not fall back to a different publisher-URL cache identity merely because its metadata came from another endpoint.
- Discovery/Trending remains a temporary account-scoped query. Favorites and Playlist membership use durable client-data records observed through shared hooks; thirty-second previews no longer own these lists. Cover metadata and live transcription jobs are optional enrichment. Playback resolves existing downloaded audio through its owner before acquiring missing live inputs.

## Cross-Domain Audio Ownership and Offline Admission

- Podcast normal playback, audiobook normal playback, and Intensive Listening
  participate in one process-wide playback coordinator on Web and Mobile. Claims
  are generation-fenced: publish the replacement before stopping the displaced
  owner, and never let a late release clear the replacement. Reusing one
  physical owner rotates generation without stopping it. Account/runtime change
  withdraws playback synchronously. Leaving Intensive may restore displaced
  owner visibility, but never restarts it without current domain play intent.
- Mobile Podcast Intensive prepares its paused audio without claiming playback.
  Opening, seeking, or closing it without Play does not retire the current
  owner. Play and explicit segment replay claim ownership and wait for the
  previous owner to stop before starting audio. This does not change the Web
  handoff or Mobile audiobook Intensive entry behavior.
- This shares playback mechanics only. Podcast retains
  `podcast_episode_progress`, ordered session-v2 ingest, Podcast cache keys,
  downloads, Clip Plans, and Live CC. Audiobook routes typed
  `audiobook_chapter` facts to `content_progress_cursors` and an exact-revision
  cache. Never translate either domain into the other's persistence records.
- An explicit offline copy is governed by a durable owner binding, not by the
  rebuildable client-read cache or cached-session display lease. Lease expiry,
  network loss, backend outage, or ordinary refresh failure must not hide an
  already retained copy. Explicit logout/account switching withdraws that owner
  immediately and fails closed. The binding neither authenticates a user nor
  authorizes a server request.
- Audiobook uses the same admission principle but keeps its exact-byte manifest,
  progress outbox, and learning outbox domain-owned. Do not migrate Podcast
  downloads or session authority through the audiobook schema. See
  [Audiobook System](audiobook-system.md).

## Current Activity authority

- Favorites, subscriptions, and playlist mutations publish Current Activity Facts only after the accepted API or persisted-store boundary. IDs are required; bounded Episode, Feed, and Playlist titles may enrich the resource.
- Download and transcription Ongoing Activity comes from the shared Podcast task registry, not a page-local array. Web `PodcastProvider` and the Mobile root bridge project it as a companion so route changes do not erase active work.
- Every terminal download or transcription outcome removes its task reference and publishes exactly one completed, cancelled, or failed Fact. Runtime/account reset clears the registry. Restored durable jobs must repopulate the same registry rather than inventing a second task source.
- Failure Facts use bounded codes only. Never place provider/backend messages, request metadata, local paths, tokens, OPML content, transcript content, or arbitrary responses in Current Activity.
- `packages/shared/src/currentActivity/domains/podcast.ts` is the capability and Fact manifest. `pnpm context:coverage:check` must pass after adding or changing a Podcast mutation.

## Podcast Artwork Recovery

- Home Continue prefers the feed thumbnail whenever the channel has artwork, even when the resumed episode advertises its own image. This shares the Library feed-cover identity and avoids an episode fetch failure/timeout turning a visible Home cover into a temporary `no-store` response. Use episode artwork only for a channel without artwork. Episode/player surfaces keep their own artwork selection; never persist temporary feed bytes under an episode key.

- Artwork downloads use the configured outbound proxy first. If that attempt raises an `httpx.TransportError`, retry exactly once without environment proxies; explicit upstream HTTP status failures and validation failures do not trigger direct retry.
- A source that still fails records the existing 15-minute file-backed failure marker. Requests during that window do not contact the upstream or extend the marker; the first later request retries lazily.
- When episode artwork is unavailable, `GET /api/podcast/episode/{episode_id}/artwork` returns a `307 Temporary Redirect` with `Cache-Control: no-store` to the associated feed artwork route. This keeps fallback temporary while allowing the feed asset itself to use normal public caching.
- An unsupported variant, missing episode/feed artwork, or failed feed artwork still ends as a no-store `404`.

## Trending Artwork Proxy and Cache

- `GET /api/podcast/trending` preserves provider `artwork_url` and adds `artwork.thumbnail_url` only while mapping the HTTP response. Capability tokens and backend paths never enter the Apple/Podcast Index metadata cache or `podcast-trending-v1.json` snapshot. Search continues returning direct provider artwork without a backend thumbnail.
- Trending thumbnail capabilities sign the fixed `podcast-discovery-artwork-thumb-v1:` payload through the existing HMAC helper. `GET /api/podcast/discovery/artwork` accepts only that capability, strips the prefix, and always requests the existing `thumb` variant. Generic legacy image-proxy tokens are rejected by this route; the scoped payload is not a valid HTTP URL in the legacy proxy. Uvicorn access logging and FastAPI validation logging redact this route's `token` value, while the Self-host Gateway access format already records `$uri` without query arguments.
- The scheduled US Apple refresh submits only global/ALL ranks 1-50 to the existing best-effort artwork coordinator after global metadata is cached. Missing and duplicate URLs are skipped. Category charts, non-US charts, and global ranks 51-100 remain lazy. The coordinator keeps its existing two-worker and six-second per-source bounds; artwork failures never fail chart refresh.
- Web resolves `artwork.thumbnail_url` through the active backend and retains its global three-request image window. Mobile preserves its ordered structured-thumbnail-to-original fallback. Older clients continue using `artwork_url`.
- Feed, Episode, and Trending variants share `CONTENT_ROOT/cache/covers/podcast/`. Successful reads and prewarm hits refresh the WebP mtime. Lifespan cleanup starts after 120 seconds and repeats daily: remove WebPs not read/prewarmed for 30 days, then prune oldest retained WebPs to 512 MiB. Expired `.failed` markers, stale `.tmp` files, and empty hash directories are also removed. Cleanup errors are cache misses/retention until the next pass, not request failures.

## Podcast Layout and Background Playback (Web)

- Shared layout wrapper: `apps/web/src/components/podcast/PodcastLayout.tsx` with global `AppTopNav` + podcast sub-tabs.
- Top-level tabs (`/podcast`, `/podcast/search`, `/podcast/downloads`, `/podcast/favorites`, `/podcast/playlists`) should hide extra local title/header row.
- `apps/web/src/context/PodcastContext.tsx` should treat native `audio` events (`play`/`pause`/`waiting`/`stalled`) as source-of-truth for UI state.
- A `play` event records intent only; `playing` is the point where normal playback becomes active. `waiting`, `stalled`, `pause`, and `error` must stop session activity until a later `playing` event.
- Retrying a terminal media error must re-resolve and explicitly reload the source at the last known position. Calling `play()` again on the poisoned media element is not a retry.
- Web/Desktop normal playback uses one bounded automatic source rebuild for network errors, four seconds without advancing media time, or 45 seconds of continuous buffering. Liveness timers are suspended while the document is hidden.
- Automatic recovery preserves the current queue, progress, and `PodcastSessionTracker`; duplicate errors from the failed source do not consume the retry budget before the replacement source is assigned. A replacement-source failure becomes explicit `failed` state, and a manual Retry resets the budget.
- Normal Podcast playback and Podcast Intensive Listening are mutually exclusive. Entering or starting the unified Podcast player must pause `PodcastContext`, and a pending normal source must not auto-play after that handoff.
- Normal-mode playback should integrate `navigator.mediaSession` handlers and interruption recovery flags (`intendedPlaying`, `resumePending`), with auto-resume only on foreground return (`visibilitychange`/`pageshow`) and never for explicit pause or near-end completion.
- Relay playback and new relay downloads require the saved opt-in (`podcastProxyPlaybackEnabled`, default off) and `features.podcast_audio_relay.state === "available"` from the [shared capability response](api-client.md#backend-capabilities). Existing local copies still take precedence. With the opt-in on, a failed or unavailable relay must not fall back to direct publisher access, including in Local-Only mode. The policy never rewrites the opt-in. See [Client Policy configuration](environment-configuration.md#client-policy-podcast-audio-and-beta-features).
- Playback reuses `/api/podcast/episode/{id}/download` with scoped `media_token` values from single/batch playback-token endpoints; browser and native media elements can issue delayed Range requests after network or background interruptions. Turning off the relay rejects token issuance and subsequent relay requests, including GET/HEAD with old tokens and Nginx cache hits. It does not delete downloaded files or bytes already delivered to a player. RSS fetches are independent and remain on the server.

## Intensive Player Bundle Memory Boundary

- `/api/content/player/podcast/{id}` must not retain its large transcript bundle in a process-local cache.
- The route selects only required database columns and builds a Podcast-specific lean block payload in a worker thread. Do not expand each transcript segment into the default-heavy generic `ContentBlock` wire shape.
- Word timing is optional and provider-independent. The full podcast response and retained player core expose only validated `timed_spans` on the exact segment text (Unicode code-point ranges; absolute episode milliseconds). Web, Desktop and Mobile Podcast Intensive Listening offer **Session tools → Highlight spoken words**. The preference (`podcastWordFocusEnabled`) starts off and is remembered on the device. When enabled, the visible playing sentence follows the offset-adjusted media clock. Only the outgoing word fades back to reading contrast over up to 200 ms of silence; reduced motion skips the fade. Masking, lookup targets and learning marks are independent. Disabled or missing timing leaves sentence playback intact. Private Windows results use the same display format without entering server storage or the shared cache.
- The Android inline podcast player opts into the recent-PCM renderer. The Expo Audio patch disables Media3 dynamic scheduling on that player so reads between progress callbacks can observe short words. Keep the normal progress interval; compare actual playhead steps, not just JS timer frequency, when upgrading Media3. The incoming row seeds its highlight before the first text commit.
- User-specific progress is merged after static bundle construction and remains authoritative.
- Final JSON encoding and optional GZip compression run in a worker thread. The response sets `Content-Encoding: gzip` when negotiated and `identity` otherwise so the global GZip middleware cannot repeat compression on the event loop; always include `Vary: Accept-Encoding`.
- Diagnose slow loads with `Podcast player bundle built:`, `Podcast player response encoded:`, `Event loop lag:`, and `Runtime census:` logs as described in `docs/playbooks/runtime-cache-diagnostics.md`.

## Podcast Playback Cache

- The public media contract remains `GET|HEAD /api/podcast/episode/{episode_id}/download`. Production Nginx owns the shared L2 cache; direct calls to FastAPI are a development/rollback passthrough, do not maintain a second disk cache, and return `Cache-Control: private, no-store` so downstream caches cannot bypass authentication.
- Nginx authenticates every public request through `/_internal/podcast/episode/{episode_id}/authorize`, including cache hits. Auth headers, cookies, and public query parameters must be cleared before the internal media data-plane request.
- The data plane accepts only loopback/RFC1918/link-local callers, resolves the upstream URL from the database, accepts one fixed range of at most 1 MiB, forces `Accept-Encoding: identity`, and validates `206`, `Content-Range`, `Content-Length`, and identity encoding before returning cacheable raw bytes.
- Nginx requests `Accept-Encoding: identity` from FastAPI's media data plane. Its slice ranges address the original audio bytes, not a gzip representation. L2 keys use `identity-v1|episode_id|media_revision|slice_range`, so previously cached encoded slices are no longer read and can age out without purging the cache. `media_revision` derives from the normalized enclosure URL plus persisted enclosure length and excludes rotating signed-query credentials.
- Only complete slices commit. A short response is valid only when its end is exactly the enclosure EOF; disconnects, invalid ranges, timeouts, and incomplete bodies must not replace an existing slice or create a hit.
- Timeout ordering is an invariant: FastAPI has a 30-second aggregate first-byte deadline with at most one short pre-header retry, Nginx has a 35-second read/lock budget, and Android Media3 has a 45-second read-idle timeout. Keep the inner layer strictly shorter than the outer layer.
- Android Media3 keeps one 512 MiB per-device L1 `SimpleCache`; its v2 key hashes
  the complete authenticated session scope (backend including deployment path +
  account ID) and episode ID, never a token or signed URI. JS binds that owner
  explicitly and native start/append requests must match its runtime generation.
  Account changes stop old playback and reject pending work, including A→B→A.
  Unbound identities bypass caching. Old unscoped keys stay untouched but cannot
  be read as v2 entries; explicit downloads remain independent. Rewind checks
  scoped L1 first, then authenticated L2, avoiding another origin request on a hit.
- Android Media3 startup liveness belongs to the native `MediaSessionService`, because RN JS timers and callbacks may pause in the background. With active play intent, an unexpected native `IDLE` state or the outer startup timeout consumes the same single recovery budget as a retriable player error. JS projects native status/events; it must not run a competing Media3 initial-playback timeout.
- Do not supply a direct publisher fallback for proxy-backed Media3 playback, even before the first confirmed frame.
- Native automatic recovery gets one full rebuild. After exhaustion it emits `playback_failed` with category, recoverability, media id, and saved position. A recoverable manual retry refreshes the proxy token, rebuilds from that position, never switches to the direct URL midstream, and clears the UI error only after playback is confirmed.
- Decoder/non-recoverable source errors remain explicit and do not expose a Retry action. User pause, buffering/recovery, and terminal failure are separate states.
- The retired FastAPI `.bin` read-ahead/warming cache (`PodcastFileStore`) must not be reintroduced; explicit offline downloads remain an independent user-owned subsystem.

### iPhone

- The patched Expo Audio player supplies HTTPS progressive Podcast audio to its existing AVPlayer through a resource loader. Local downloads and known playlist formats bypass it. It stores complete 256 KiB publisher blocks or 1 MiB gateway-aligned blocks in `Library/Caches/NoQuitLingoPodcastPlayback-v1`. A single 512 MiB disk LRU caps retained media for the installation. iOS may purge the files; they are not downloads or an offline playback guarantee.
- A publisher must return a validated identity-encoded `206` with a strong ETag and permit storage. For server playback, the existing scoped media-token URL must return `X-NoQuitLingo-Podcast-Device-Cache-Tag` on its authorized `206`. FastAPI hashes the final logical publisher URL and strong ETag for this opt-in; the existing gateway URL/length revision is not a strong byte validator. Nginx preserves public `private, no-store` and reauthorizes even on a gateway hit. A client session checks the representation and authorization before reading disk (a one-byte range when a local hit is possible).
- Cache identity includes backend deployment and account, episode, source kind and URL, then the validated representation. Proxy tokens never appear in disk names or index data. Binding a new owner stops stale transports and fences final writes, including an A→B→A switch. Clear removes disposable playback bytes only and prevents existing loaders from repopulating them; a fresh player may cache again. Refresh reads usage without starting playback. Older iPhone binaries may show Unavailable until rebuilt.
- AVPlayer may ask for all remaining bytes. The loader holds that request open while enough audio is buffered, rather than fabricating EOF or downloading the episode up front. New seek and metadata requests can start without waiting for buffer drain. Direct playback follows up to ten HTTPS redirects per range; server media-token requests never follow redirects. A successful redirected publisher audio response that cannot be retained (for example `no-store`) hands its resolved HTTPS URL to the same player's uncached fallback instead of traversing the trackers twice. That destination is not saved for a later open. Other failures fall back once to the original uncached URL; resume position and pause/play intent stay with the player. A `no-store` episode can play normally without increasing the Settings counter. Disk read or write failures do not prevent network playback.

Focused verification:

```powershell
uv run pytest tests/test_podcast_download_routes_unit.py tests/test_podcast_nginx_slice_config.py -q
uv run pytest tests/test_podcast_nginx_slice_cache_e2e.py -m manual -v
pnpm --filter @noquitlingo/mobile typecheck
```

On a Mac after installing the patched dependencies, run the standalone range, disk, and AVFoundation checks from the repo root:

```sh
cache_test=$(mktemp -d)
xcrun swiftc -swift-version 5 \
  node_modules/expo-audio/ios/PodcastPlaybackCache.swift \
  node_modules/expo-audio/ios/PodcastCacheResourceLoader.swift \
  apps/mobile/scripts/test-ios-podcast-playback-cache.swift \
  -o "$cache_test/playback-cache" && "$cache_test/playback-cache"
```

For iPhone release qualification, use a fresh dev build and disposable test account. Compare time to first sound with an uncached baseline on a long MP3/M4A. Confirm the first range plays and data use stops growing while the player is paused and buffered. Rewind and seek, background with the screen locked, then relaunch and verify a warm hit by network bytes, not Settings size alone. Repeat for direct and HTTPS server Playback Mode through the gateway, including token rotation/denial and a publisher or older server without a validator. Use Settings → Podcast → Playback Cache to Refresh and Clear while playback is active; confirm the explicit Downloads library is unchanged. Verify recovery with constrained storage and an account switch while a range is in flight. The host AVFoundation checks and an unsigned iOS build do not substitute for that device pass.

## Optional local elapsed-playback measurement

- Media3 exposes `getActualPlayingSnapshot()` independently of PCM statistics,
  progress snapshots and functional activity ledgers. It reads one process-local
  counter, starts no service, performs no storage access, and creates no timer.
  The scalar is synchronized independently of the player; its fresh getter does
  not wait for the main-looper queue or call ExoPlayer while holding the lock.
- `start` returns an ephemeral measurement epoch/source-generation receipt. A
  consumer must bind to that receipt, not the first queued status event. Older
  native binaries have no measurement capability; do not infer elapsed listening
  from media position or play intent as a fallback.
- Actual `isPlaying` transitions accrue monotonic real elapsed time, excluding
  pause, buffering, suppression and errors. Rate changes do not multiply it.
  Recovery retains the counter, while a new start creates a new epoch. Player
  identity fences stale recovery callbacks. Stop/service teardown closes the
  interval but retains one final in-memory snapshot for reconciliation.
- The pinned `expo-audio` patch exposes the same optional scalars in fresh
  `AudioPlayer.currentStatus.actualPlayingSnapshot`. Do not use the hook's cached
  event snapshot as a foreground reconciliation read. Android measures native
  `isPlaying`, not its buffering-time exported play intent; iOS observes native
  time-control/rate/readiness with a sleep-inclusive monotonic clock. Native
  source replacement retains a player's epoch, with teardown/release fencing.
  Rebuild the client; JavaScript/OTA cannot provide this capability to old binaries.
- These scalars contain no account/content identity and are not persisted or sent
  by the native module. Only a current app-owned reader may use matched deltas;
  a new epoch is baseline-only. They are not proof of audible output or attention.
  Device tests with suspended JS remain necessary before qualifying background
  invitation timing. No invitation or optional event is enabled by this native
  capability alone. The Mobile invitation bridge initially binds under verified
  configured admission, then preserves only its local scalar baseline through
  ordinary credential expiry using the separate local identity/owner fence. SDK
  and functional network authority do not inherit that fence. It checkpoints
  before audio-owner retirement and app-state
  reconciliation, and drops context-crossing intervals. Live CC's Android fallback
  transfers this reader to its audible Media3 replacement, then rebaselines Expo
  on restoration. Reuse status transitions/cadence; do not add a JS keepalive.

## Podcast Live CC

- Podcast Intensive Listening uses one transcript-backed flow on Web and Mobile. Do not expose separate Focus/Intensive modes: enter in `Mask` and keep one toggle labelled for the next action (`Show` while masked, `Mask` while visible). Web keeps it in the header with episode identity and Session Tools. Mobile places it above Back to playing sentence in the transcript viewport.
- In `Mask`, blur hidden sentence text and row timestamps, hide the decorative playback pulse while retaining its space, and keep obscured content out of accessibility. Manual and final-replay context reveals expose sentence text and timestamps; revealed words/collocations support direct lookup even outside the playing row. Manual reveals persist through time and sentence navigation until the visibility toggle or content identity changes.
- Visibility changes preserve the visible transcript neighborhood without moving the audio clock. On Web, keep the same sentence renderer and mounted tokens across Show, Mask, and reveals; verify switching with browser-frame geometry assertions, not only mounted-slot tests. On native Mobile, use one wrapping text node under the veil until the row is revealed. Keep list identity and size anchoring so differences in wrapping after interactive words mount do not send the reader away from the visible cue.
- Manual browsing pauses auto-follow on Web/Desktop and in native Mobile Podcast Intensive Listening. Back to playing sentence returns to the live row and resumes following without seeking. Explicit transcript sentence play/replay resumes following and returns to its target; Web/Desktop previous/next controls and Mobile Study Basket jumps and Mark replay do the same. Revealing masked text or looking up words does not resume following. Intensive progress supports tap seeking and drag preview with one seek on release. Quick Jump still rejects the global Mask mode, including manually revealed rows; direct pointer lookup is a separate interaction. `Mark` may replay the current sentence using the persisted total-play count, and optional final-play context remains bounded to the overlapping replay window.
- Intensive Listening and saved Clip Review use the same repeat icon for an A–B range: **A** before placing the start, **B** while awaiting the end, and **AB** when the loop is active. Keep the rounded arrows static and preserve the existing button border: outlined in Intensive Listening, borderless in saved Clip Review. Use secondary text color for **A** and primary text color for **B** and **AB**. Keep this distinct from the sentence Loop and Mark controls.
- Live CC belongs to normal podcast playback, not to Intensive Listening.
- Web Live CC is owned by `apps/web/src/context/PodcastContext.tsx` and rendered from `apps/web/src/components/podcast/PlayerBar.tsx`.
- Live CC enabled lifecycle is distinct from its playback-coupled runtime status. Publish activation once when the current enabled session first reaches `listening` or `synced`, and publish deactivation once after an explicit shutdown. Playback pause/resume or seek may move status between `paused` and `listening`/`synced` in Ongoing Activity, but must not create default Recent Actions that repeatedly announce Live CC pause or activation.
- Mobile observes actual playback state, including native pause and episode completion, not only the page's Play/Pause taps. While enabled but paused, retire the realtime connection and retain caption UI; do not leave an idle upstream session waiting for audio or surface late errors from that retired session. Enabling while paused must defer connection until playback resumes. Resume opens a fresh caption session; seeks and timing changes while paused must not reconnect.
- For desktop-file playback, Web Live CC first reuses a completed timed transcript from `/api/content/player/podcast/{episode_id}` and synchronizes those segments to the local audio playhead. It starts the realtime caption controller only when no usable prepared transcript is available. The audio remains local even when the active account backend—and transcript bundle—is remote. Prepared-caption sync must sample the media clock as a fallback instead of relying only on `timeupdate`, which is not reliable enough for Electron local-file playback.
- Prepared-caption loads must be aborted and discarded when Live CC is turned off or the episode changes. Until the audio-asset hash contract is implemented, this reuse is an episode-level best-effort optimization and must not be described as hash-verified.
- Native mobile Live CC belongs in `apps/mobile/app/podcast/player.tsx`; when active, it may replace the large artwork/title stage with a live-caption stage while keeping playback controls stable.
- Current non-Android mobile Live CC transport uses `expo-audio` `AudioPlayer` sample events through `AudioService.startLiveCaptionSampleStream`, then `apps/mobile/src/features/podcast/mobileLiveCaptionController.ts` streams resampled binary PCM to `/api/voice/captions/ws` in `continuous` mode.
- Mobile should only enable the `Live CC` control when the episode has a playable audio URI and the native transport supports sampling. Android capability comes from the Media3 module, not whether an episode has finished loading; an early activation waits for actual playback through the controller's deferred-start lifecycle. Sample attachment still requires a loaded player. Subscribe to availability changes without subscribing the full player screen to progress ticks, and recheck eligibility at activation rather than capturing a render-time result. Loading must never be reported as an unsupported device.
- Android Expo audio sampling is Visualizer-backed waveform data, not decoded PCM; do not request `RECORD_AUDIO` or enable Android Live CC through that path. Android Live CC uses the `apps/mobile/modules/noquitlingo-media3-audio` Media3 PCM tap so captions consume decoded audio from the same playback pipeline.
- Discovery expiry alone does not end an authorized caption stream. Check the current offer and consent again after credentials, before opening a new stream. A withdrawn offer is not a connection error. Likewise, check Clip and alignment uploads at dispatch; never repeat a submitted request to recover discovery.
- The backend selects the [profile assigned to `live_cc`](environment-configuration.md#speech-recognition-profiles) independently of `dictation`. Both use the authenticated `/api/voice/captions/ws` contract. Product clients do not select providers or upstream URLs.
- Live partials are revisioned replacement snapshots per segment, not append-only deltas. Web and Mobile keep final segments and replace only the current partial. Mobile seek/re-anchor starts a fresh caption session because the public protocol intentionally has no vendor-shaped commit/reset control.
- Alibaba Fun-ASR and iFLYTEK WebSockets honor `REALTIME_CAPTION_USE_PROXY` (default `true`) and the configured `PROXY_URL`. Voxtral is loopback-only and never proxied. See [Realtime Captions](voice-integrations.md#realtime-captions) for permissions and session limits.
- Live CC output is ephemeral and must not be persisted as canonical `PodcastEpisode.transcript_segments` unless a later explicit draft-review/promotion workflow is designed.
- Intensive Listening should not show Live CC controls; it uses completed transcript segments.

## AI Transcription (Intensive Listening)

- Current job-architecture design: [Podcast transcription job architecture](../plans/2026-07-06-podcast-transcription-job-architecture-design.md).
- Mobile Live CC / Intensive alignment design: `docs/plans/2026-05-03-mobile-podcast-live-cc-intensive-alignment-design.md`.
- [Deployment modes](podcast-transcription-deployment-modes.md): assign `podcast_transcription` to one Alibaba file, authenticated worker or installed local route. An installed engine alone does not enable server Podcast jobs. Admission binds the route to the job; a timeout, restart or configuration change must never trigger another submission.
- Only the qualified Alibaba `fun-asr` route accepts a stored publisher URL. A remote upload needs a staging base the selected executor can reach. Connected Desktop's local default, worker requests and Audiobooks do not inherit the Podcast profile's credentials.
- Engines in `app/services/transcription/`:
  - `aliyun_bailian.py` (Alibaba file ASR)
  - `remote.py` (remote GPU worker HTTP client)
  - `sensevoice.py` (local SenseVoice GPU)
  - `faster_whisper_engine.py` (local faster-whisper; `TRANSCRIPTION_LOCAL_ENGINE=faster_whisper`)
  - `aligned_asr_engine.py` (CUDA-only: `qwen3_asr` and `cohere_transcribe` use the pinned Qwen3 Forced Aligner; `cohere_transcribe_2_nano` uses Nano's native English word timestamps without Qwen)
- Aligned ASR owns native-BF16-or-FP16 selection (never emulated BF16), non-overlapping 240-second canonical chunks, and fail-closed result validation. Default low-memory mode releases GPU models after use and unloads the recognizer before loading a separate aligner. Opt-in `TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED=true` retains the configured engine's models across jobs, with `TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS=600` by default; idle cleanup waits for active/queued jobs, and failures reset retained models. See the deployment playbook for memory qualification. Routers and Podcast persistence continue to consume only `TranscriptionResult`.
- For `cohere_transcribe`, `TRANSCRIPTION_COHERE_BATCH_SIZE=1..8` controls only processor-row micro-batching, not files, chunks, or concurrent jobs. Keep the default `1` for maximum compatibility; the tested RTX 2080 Ti can use `8`. Qwen remains batch 1. Both Cohere engines generate the first real FP16 row alone before batching others, preserving the processor's row order without duplicate inference.
- Forced-alignment tokens are timing anchors, not display text. Restore their original transcript spans, including hyphens, curly apostrophes, and quotes; fail on lexical mismatch rather than silently returning punctuation-free tokens. Validate that published segments retain the recognizer text (apart from whitespace).
- Validate every raw word timestamp before grouping tokens. A final word that starts inside a hard-cut chunk may overhang its end by at most one second and is clipped to the decoded boundary; larger overhangs or words starting outside the chunk still fail closed.
- Existing transcripts that lost punctuation require regeneration after restarting the worker with the fix. Do not try to invent punctuation from stored alignment tokens or silently rewrite published transcripts.

### Transcription APIs

- `features.podcast_transcription` advertises Mobile input
  and Connected Desktop execution separately from usage policy. For a new
  publisher job, `POST /api/podcast/episode/{id}/transcription-job` accepts the
  episode ID in the route and `executor=publisher_url` in JSON, with no audio.
  Desktop-local registration uses the same route with `executor=desktop_local`.
- Exact downloaded audio: `POST /api/podcast/episode/{id}/mobile-transcription-job`
  accepts a multipart file only under the explicit `mobile_upload` policy.
- Remote worker job pattern: `POST /api/transcribe/jobs` + `GET /api/transcribe/jobs/{job_id}`.
- App task batch reads return each accessible episode's owning user's active task, or latest terminal attempt when no task is active. `/transcription-jobs/current` and queue admission remain active-only. A stale task is returned as `interrupted`, not silently dropped from the batch; clients map interrupted/cancelled tasks to a retryable failure. Other users' jobs and unsubscribed episodes are not substitutes for the requesting user's task.
- The same batch response includes `transcripts` with lightweight published `revision`/`available` pairs. This content read follows `/content/player/podcast`'s authenticated shared-episode access, independently of per-user task/subscription access; an unsubscribed saved episode can still validate its public content without exposing another user's job.
- For `mobile_upload` the worker can fetch an `audio_url` for a temporary staged artifact. That is not a publisher URL. Retain the artifact when submission is uncertain; do not retry against another route.
- Desktop local executor failures report through `POST /api/podcast/transcription-jobs/{job_id}/failure`. The backend accepts this transition only for the owning user's `desktop_local` job and updates the episode summary to `failed`, so list surfaces do not rehydrate a permanent active spinner.

### Data and Frontend Contracts

- Transcript storage: `PodcastEpisode.transcript_segments` (JSONB).
- `PodcastEpisode.transcript_revision` is an opaque publication revision, not a task ID or timestamp. Normal/desktop result saves and background ASR publish it in the same transaction as the segments. Empty publication uses `missing`; an existing valid array migrates to the per-resource `legacy` baseline without rewriting the transcript. A running/failed replacement job retains the previous publication; the player can still return that content until replacement succeeds. New ORM imports containing segments also get an initial revision.
- The static podcast player bundle cache uses a short TTL; the app-wide cache sweep must remain periodic so expired transcript payloads do not accumulate in a long-running Uvicorn process.
- Web intensive flow: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx` + `apps/web/src/views/player/UnifiedPlayerView.tsx`.
- Web intensive bundle loads must pass an `AbortSignal` so route disposal and development StrictMode remounts do not leave duplicate transcript responses running.
- `UnifiedPlayerView` includes server-synced Study Basket (`/api/study-basket/{source_type}/{content_id}`) for staged words/collocations/bookmarked subtitle sentences and one-click batch submit to review queue. Keep the Clip Plan element identities stable across playback clock ticks; update them for actual plan, availability, or materialization changes.
- Podcast Clip Plans use the stable `podcast-episode:{episode_id}` scope, independent of analytics listening-session IDs. This keeps unmaterialized Study Basket and structured behavior signals eligible across visits. Coverage is a cumulative target: keep the highest-ranked representative of windows with at least 80% overlap of the shorter window, assign each candidate its minimum coverage on that full current pool, then exclude actual saved Clip windows. Confirmed-plan snapshots do not exclude unselected candidates. Same evidence and coverage produce no further Clips after saving; raising coverage or changing evidence can add material. When local Clip-capable audio is available, the Study Basket Clip affordance must not require playback to start first.
- Plan confirmation locks the episode before the plan, reuses exact Clip keys and rechecks the 80%-of-shorter-window overlap rule against current saved Clips and the current selection. An overlapping different key requires a plan refresh, preserving old Clip identity, assets and scheduling. After confirmation clients refresh the draft and keep coverage adjustable. Draft responses include unfinished Clips separately so continuing creation cannot abandon pending audio preparation; ready/scheduled Clips must not be reannounced on reload. Concurrent loads share in-flight audio recovery by Clip ID, and audio-duration discovery must not invalidate an active confirmation.
- Intensive keyboard mode supports `podcastKeymapMode` (`standard` / `vim`), with vim navigation and quick-jump interactions.
- Study Basket item navigation uses `Shift+ArrowUp` / `Shift+ArrowDown`, with `Shift+K` / `Shift+J` aliases outside Quick Jump; activating an item must match its pointer-click behavior.
- Subtitle sync supports per-content offset via `subtitle-offset:{sourceType}:{contentId}` and shortcuts (`[`, `]`, `\`).
- Native mobile intensive flow should use `/player/podcast/{episodeId}` (`apps/mobile/app/player/[sourceType]/[contentId].tsx`) as the canonical Intensive Listening route.
- The old native `/podcast/intensive` page is not a product surface; visible mobile entries should go through transcript status and open `/player/podcast/{episodeId}` only when transcript status is `completed`.
- Mobile entries from feed detail, normal player, downloads, favorites, and continue surfaces share one transcript-action path: follow pending jobs, open completed transcripts, and consult the capability for new jobs or retries. Only explicit `mobile_upload` downloads and sends audio. Missing/invalid capability, unavailable publisher input, or publisher job failure never falls back to upload.
- For exact-audio transcription, stream the downloaded file as a native URI multipart part through `nativeMultipartFetch` and the shared authenticated API client. Expo's default fetch can materialize the entire multipart body in memory before sending; do not use it for full-episode audio uploads.

## Played-audio Transcript Alignment

- **Settings → AI permissions → Podcast subtitles** is one default-off choice
  (stored as `live_cc`) for Live CC and tap-to-align. Disclose the audio and
  actual recipient for each configured use. Approval of both purposes works
  in either order. Adding alignment preserves a prior Live CC grant but
  does not authorize sending excerpts until the learner reviews the change.
  Alignment runs only on tap and does not turn on Live CC. Clips, Dictation,
  and full-episode transcription remain separate.
- Settings includes `alignment_recipients` on the `live_cc` choice when the
  route is configured. `features.podcast_alignment` advertises general support;
  the player can offer the action before approval, but sending requires
  both `enabled` and `alignment_enabled`. `POST /api/podcast/episode/{id}/align-transcript` checks the
  initiating grant before reading PCM, before the provider opens, and at each
  provider audio send.
- Input is a bounded 15/30-media-second window of actual playback PCM16 mono
  16 kHz, its media start/end, and the displayed transcript revision. No publisher
  URL or local file path is accepted. Post-speed PCM timestamps are mapped through
  the supplied media interval; native pre-speed PCM retains a 1:1 mapping.
- [Assign `podcast_alignment`](environment-configuration.md#speech-recognition-profiles)
  to a route that returns ordered word times (currently Alibaba Fun-ASR
  realtime). A disclosed Live CC route is required, not an active caption
  session. There is no fallback to that route or to Clip. Only the alignment
  destination receives the requested window, up to 30 seconds of played audio.
- Preserve native word timing through text normalization and confidence checks.
  Ambiguous/repeated text, unrelated speech and contradictory timing anchors
  return no offset. Only `matched` contains a correction; positive offsets delay
  subtitle presentation. Never publish a client's correction into the shared
  transcript or infer a whole-episode guarantee from one short window.
- Admission is one active request per account and four per process with no queue.
  Upload size/time and provider execution are bounded. SQL sessions close before
  ASR; transcript revision is rechecked afterward. Disconnect cancels the owned
  request. PCM, recognized text and provider errors are not logged or persisted.
- Intensive players show the alignment icon beside manual offset controls
  only when the route, transcript, and playback capture are available and
  Podcast subtitles is on. Manual adjustments remain available without consent
  or a configured profile. Capture is bounded rolling history, not microphone
  input or whole-file decoding. Upload occurs only on the user's action: try
  15 seconds first, with a same-session 30-second fallback only for eligible
  insufficient-match results.
- Automatic corrections normally last only for the current audio source/session
  and transcript revision. Mobile Intensive Listening retains a successful
  correction (and later timing nudges) in the account-scoped download record
  when playing that exact copy. Restore only the numeric offset for a matching
  transcript revision, including offline and after relaunch. Reset removes it;
  deleting or replacing the download discards the old correction. Do not store
  provider output, overwrite manual preferences, or sync this record.
  Source retirement, account changes, manual edits and seeks fence in-flight
  results. An ordinary seek does not erase the correction; a later ad can
  require another explicit alignment.
- Intensive and normal Expo Audio playback opt into the `expo-audio` recent-PCM
  patch. The installed binary must contain that patch; shipping only JavaScript
  cannot add the native snapshot method. Normal Android Media3 playback uses its
  existing decoded-PCM tap and a bounded client history.
- Desktop remote playback uses a renderer-owned `noquitlingo-podcast` capability:
  publisher bytes stream through the main-process transport with Range support,
  while playback and AudioWorklet capture remain in the renderer. Publisher
  playback and direct file downloads share isolated Electron system networking:
  system proxy/PAC routing and automatic reserved fake-IP DNS screening apply.
  Screening does not pin the final connection IP; see
  [Desktop networking](desktop-runtime-release.md#system-audio-networking-and-host-local-backend-trust).
  The alignment action never swaps to an independently downloaded audio variant.
  Desktop transcript generation reuses or downloads a local file before submitting
  `local_file_path` to the loopback Python runtime. Repair and HTTP worker uploads
  consume that file; the server Podcast executor is a separate URL-fetch path.
- Browser capture is limited to readable downloaded/cached/proxied sources.
  Direct publisher playback retains its existing non-CORS path and reports
  alignment unavailable rather than weakening browser security.

## Recent-audio Transcription During Normal Playback

- The ordinary Mobile player and Web/Desktop player bar expose an explicit recent
  segment action. It freezes the latest 15 **media seconds**, pauses main playback,
  and opens a Mobile Bottom Sheet or an 18rem Web/Desktop sidebar (a bottom sheet
  on narrow screens). Normal playback maintains bounded PCM history without
  polling recognition. No episode download or existing subtitles are required;
  the action does not change episode transcripts or subtitle offsets.
- `features.podcast_recent_transcription` and the authenticated
  `POST /api/podcast/episode/{id}/transcribe-recent` use
  [the profile assigned to `clip`](environment-configuration.md#podcast-clip-transcription).
  The backend checks Clip consent before reading PCM and rechecks it immediately
  before sending a single WAV to the configured Clip ASR model over HTTPS. There
  is no fallback or episode transcript write. The existing admission limits,
  upload bounds, deadlines and disconnect cancellation still apply. Under
  [hosted enforcement](hosted-usage.md), Clip requires the approved Fun-ASR
  Flash route and its own `podcast_clip` allowance. It shares spending limits
  with other paid features, not the full-episode transcription counter.
- `prepare_audio=true` adds capture stage/rate validation and returns the same
  normal-tempo PCM supplied to ASR. Native pre-speed PCM passes through unchanged;
  post-speed Web/Desktop PCM uses bounded inverse-tempo FFmpeg processing.
  Capability fields `prepared_audio` and `tempo_restoration` distinguish the
  response contract and conversion support. Alibaba Fun-ASR Flash and
  Deepgram may return timed spans on this exact WAV clock. Alibaba Qwen
  ASR Flash is text-only. Empty text means no speech;
  there is no automatic 30-second fallback.
- Capture belongs to the normal playback owner, so opening the full player does
  not start the history from zero. Expo Audio normal playback requests
  `enableRecentAudioWithSampling`; the native `supportsRecentAudioSampling`
  capability gates the shared pre-effects tap used by both history and Live CC.
  Older binaries keep the existing Live CC path and report recent capture
  unavailable; install a rebuilt iOS client to enable it. Media3 retains at most
  45 decoded seconds and crops at the latest reported native playhead to
  exclude queued future audio. Media3's independently rounded resampling packets
  can contain slightly fewer frames than their native media intervals imply;
  recent snapshots regrid actual PCM through those intervals onto a 16 kHz
  timeline instead of accumulating fractional-frame loss. Sequence gaps and
  missing timeline intervals remain unavailable. Source/tap generations and seeks
  fence the history. Closing Live CC must not disable the normal player's PCM
  history.
- The Mobile full player listens for a shake only while focused, foregrounded,
  and actively playing its episode. One deliberate shake, with acceleration
  followed by a quick opposing brake, requests the same 15-second capture as
  the Clip button and gives one haptic cue. If listening starts mid-motion,
  a strong opposing pair can qualify before the first resting reading. A bump,
  a tilt, or two phases separated by a sensor gap do not qualify.
  On iOS and Android, if the first fresh motion reading arrives more than two
  seconds after an actual background return, a shake that opens Clip within
  the next ten seconds can show a one-time notice with the measured wait
  (rounded to seconds). Only a displayed notice sets the installation-local
  flag. Foregrounding alone, cold starts, calibration, manual taps and failed
  captures do not show or consume it; the Clip button never waits for motion.
  An incomplete audio window shows a three-second notice and leaves playback
  running. **Settings → Podcast → Shake Strength** saves an account preference
  from 1 (Gentle) to 5 (Firm), with 3 as the default. Both platforms use peak
  thresholds from 0.50 to 4.50 g in 1.00 g steps (2.50 g at Default). Higher
  levels need more acceleration, not more shakes. Calibration uses the same
  detector as playback, but only changes the icon and plays a haptic cue; it
  never captures audio, pauses playback, or opens Clip. Changing the level
  allows a new test immediately. Deploy the updated preference allowlist
  before shipping clients that save this key.
  Android builds compile `expo-sensors` from source to apply the repository's
  patch for 50 Hz accelerometer sampling. Check the sensor list and rate with
  `adb -s <serial> shell dumpsys sensorservice`. When Android reports no default
  accelerometer, the eligible player shows one notice per mounted Clip control
  directing the listener to the Clip button; playback continues. In development builds,
  Expo's launcher settings expose the separate **Shake device** menu gesture.
- Web/Desktop recent capture and Live CC's media-element fallback share one Web
  Audio source per element. Retiring a captured element closes its graph; changing
  transport uses a fresh element so ordinary cross-origin playback remains audible.
- Desktop's own streaming transport and native Mobile support downloaded and
  online sources. Browser capture requires readable download/cache/proxy playback;
  direct `remote` sources remain unavailable, including when backend proxy playback
  is disabled. Downloading audio does not make provider recognition offline.
- `usePodcastRecentTranscription` owns one frozen capture ID, media interval and
  PCM payload. Recognition retries reuse it. A history discontinuity invalidates
  the live ring, while already-copied audio survives pause/seek/rate changes within
  the same source. Episode/source or account/runtime retirement cancels requests
  and rejects late results. Closing releases temporary audio and the segment's
  conversation. On Mobile, dismissing the sheet resumes the current episode at
  its current position and rate if the Clip paused active playback. Resume is
  scoped to the original playback owner, source, and account runtime. Web/Desktop
  keep the main episode paused.
- Explicit replay uses a separate 1× short-audio player and the shared playback
  lease used by dictionary pronunciation. `DictionaryModal` / `WordInspector`
  appear above the retained segment. Whole-segment questions use
  `POST /api/podcast/episode/{id}/recent-follow-up`, bounded transcript/history and
  the shared `llm_service`; their conversation is independent of word lookup.
- Save requires nonempty text and replayable prepared audio. The account-scoped
  Mobile Documents/MMKV or Web IndexedDB outbox first persists the prepared WAV
  and frozen payload, then calls
  `POST /api/podcast-review/episodes/{episode_id}/recent-clips` and the existing
  Clip asset upload. `origin=recent_capture` permits a null `plan_id` under a
  conditional constraint; Plan Clips still require a Plan. Capture keys are
  idempotent, and `source_sha256` pins the uploaded WAV bytes. No Planner,
  whole-episode cutter or subtitle publication is involved. `Saved` means the
  managed asset is ready, not merely queued; failures retry the same scoped task.
  Alembic `a53c81e7d902` and Desktop local schema 38 add this origin contract.

## Client Subtitle Read Ownership

- Prepared subtitles in Web normal playback and transcript context in Web episode review share the bounded `player-core` read cache. A cached subtitle is not a playback credential, current progress, or review session.
- Normal prepared captions render before validation and remain usable during temporary refresh failures. Revision-retained player content has no time-based display expiry; unmarked temporary rows keep their display deadline. Scope changes and confirmed denial retire the active prepared session; confirmed content invalidation refreshes it without blanking the old display first. Realtime ASR output is not persisted in this cache.
- Web `usePodcastPlaybackSource` resolves explicit downloads before live playback metadata, cancels obsolete requests and releases owned Blob URLs. Both unified playback and episode review consume it, but retain separate progress/session authorities. Subtitle refresh does not recreate a review session, and changing backend/account unmounts the old review UI.
- Web/Mobile unified players, Web episode review and active normal-playback prepared captions validate the published revision. They wait for an existing core refresh before deciding another is needed, retain old subtitles while replacement is pending, and do not refetch the full body for the same completed publication on every reopen. Feed completion invalidates only catalog snapshots and signals a version recheck; it does not blank the player's core.

## Local Review Ownership

Whole-episode Review uses `/api/learning/local/*` with domain `podcast` and the
legacy `content_review_*` scheduler. Clip Review uses its own
`/api/podcast-review/local/prepare/{new|due}` and `/local/evidence` routes over
`podcast_review_*` plus the shared FSRS adapter. Clients save frozen selections and
comprehension/assistance evidence; neither local path invents Ratings or due dates.

Clip preparation is read-only with respect to sessions. An existing server session
resumes its entire ordered pending selection; a new local session may select the
Clips whose audio has been verified. Restore active/pending evidence before consulting
inventory. Restricted preparation has explicit Retry; replay conflicts retain their
journal and block dependent answers. See [Content Review](content-review-queues.md#podcast-clip-local-review)
and [Local data](local-data.md#podcast-clip-evidence-and-audio).

## Review Clip Audio Assets

For retained file conversion, use the [explicit offline review-audio runbook](s3-storage-foundation.md#explicit-retained-review-audio-conversion).
It preserves independent Asset ownership and learning/review history, never
reconstructs audio from an Episode, and does not delete the original directory.

`learning/managed_podcast_review_assets.py` owns already-cut uploads, independently
of Episode audio, transcript publication, Clip Plans and scheduling. Canonical
M4A is fully validated without reencoding; other standalone media uses bounded
native normalization. The App shares one managed-file runtime and finite upload
admission; never restore the removed filesystem writer or perform native work in
a caller-owned SQL session.

The owner-scoped Asset retains its first source/canonical mapping and remains a
retention owner even without a remaining Clip. Private GET/HEAD/304/Range admission
uses the exact Asset owner and current managed link; managed audio stays
server-delivered, not CF. Legacy paths need explicit conversion rather than an
HTTP filesystem fallback. See [Managed Podcast review audio](s3-storage-foundation.md#managed-podcast-review-audio)
for lifetime, concurrency, recovery and qualification details.

Successful retained responses bind `podcast-review-audio/{id}/v1` to the canonical
SHA-256 and immutable ETag. The client audio owner separately verifies complete bytes,
publishes metadata only after reopening them, and protects preparation/playback leases.
Limits are 16 MiB per asset and 128 MiB / 256 files per account scope. Mobile private
Documents, Desktop restricted file IPC and Browser IndexedDB adapters remain separate;
completed upload tasks do not serve as the retained playback store. Audio failure offers
Retry without a raw URL fallback while local access is registered. Runtime qualification
of these adapters and session/eviction interleavings remains deferred.

## Audio Format Support

- Native (soundfile): WAV, FLAC, OGG, AIFF.
- faster-whisper uses PyAV for MP3, M4A, M4V, AAC, MP4, WebM, and Opus.
- Aligned ASR requires system FFmpeg for every input and streams one decode into mono 16 kHz WAV chunks no longer than 240 seconds; it does not load a full Podcast into memory.
- A system FFmpeg is optional for healthy faster-whisper compressed audio but required for aligned ASR and to repair malformed packets or an inconsistent playback timeline.
- Resolution order is `TRANSCRIPTION_FFMPEG_PATH`, then `ffmpeg` on `PATH`; Desktop does not bundle or auto-download FFmpeg.
- Desktop `local_file_path` transcription jobs request `repair_playback_audio=true`. The loopback runtime compares declared duration with fully decoded duration (0.5-second tolerance) in addition to detecting decoder errors.
- When FFmpeg is unavailable, the playback-repair preflight fully decodes through PyAV without buffering. Healthy files continue unchanged; a decoder error or duration mismatch fails with `ffmpeg_required_for_playback_repair` before local or remote ASR runs. The separate faster-whisper truncation guard can return `ffmpeg_required_for_audio_recovery` for jobs that did not request persistent playback repair.
- When FFmpeg is available, an affected file is transcoded to a staged 128 kbps MP3 and validated before either local or configured remote ASR consumes it.
- The repaired sibling is committed as `<source-stem>.noquitlingo-repaired.mp3` only after ASR succeeds. The original download is not overwritten; it remains rollback material and is tracked in the scoped Desktop audio record.
- Completed local ASR results may include `playback_audio_repair`. Before saving the transcript, Web validates and registers that path, scales existing position from the old declared duration to the repaired duration, and clears the episode's stored subtitle offset. Removing the offline episode removes both the repaired asset and its retained source.
- Playback repair is the primary response to a malformed local media timeline. Automatic subtitle alignment remains a separate future fallback for dynamic-ad or genuinely different audio variants.

Install FFmpeg when recovery is needed, restart the transcription runtime, and retry:

```bash
# Windows
winget install --id Gyan.FFmpeg -e

# Ubuntu/Debian
sudo apt install ffmpeg

# macOS
brew install ffmpeg
```
