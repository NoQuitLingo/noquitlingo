---
name: Audiobook System
summary: Runtime ownership for local, uploaded, and subscribed RSS audiobooks across backend, Web/Desktop, Mobile, offline storage, progress, transcripts, learning state, and Current Activity.
---

# Audiobook System

## Purpose

This playbook is the source of truth for the implemented audiobook runtime. It
covers operator-managed books, authenticated managed uploads, and public RSS
subscriptions without treating audiobook chapters as Podcast episodes.

Related contracts:

- [Podcast Runtime](podcast-system-runtime.md)
- [Content Source Library](content-source-subscriptions-v1.md)
- [API Client](api-client.md)
- [Client Read Cache](client-read-cache.md)
- [Desktop Runtime](desktop-runtime-release.md)
- [Mobile Architecture](mobile-architecture.md)
- [Async Database Sessions](async-database-session-boundaries.md)

## Domain Ownership

- `content_progress_cursors` remains the single audiobook resume authority.
  Listen and Intensive Listening share one cursor and retain the internal
  `casual|timeline` compatibility values.
- Podcast keeps `podcast_episode_progress`, session-v2 ingest, downloads, cache
  identity, clip review, and Live CC. Do not write audiobook facts into Podcast
  rows or construct fake `PodcastEpisode` objects.
- `builtin:audiobook:local` remains scanner-owned for operator folders and
  managed uploads. RSS editions live under `builtin:audiobook:rss`; local scans
  must never deactivate RSS books or chapters.
- RSS feed identity and membership are distinct. `audiobook_feeds` and aliases
  are shared source facts; `audiobook_subscriptions` is private per-user
  membership. Unsubscribe removes membership, not shared source data, retained
  downloads, progress, or learning history.
- An audiobook chapter is identified by opaque, stable `track_id`. Display
  order and legacy `track_index` are presentation/compatibility fields and must
  not become durable scope identity.
- Feed/source revision and exact prepared media revision are different facts.
  A feed refresh can change metadata/order without changing bytes; a SHA-256
  media revision binds an exact prepared asset or transcript.

## RSS Feed Lifecycle

`app/services/content/audiobook/feed_module.py` owns preview, subscribe,
unsubscribe, refresh, reconciliation, and composed read projections. Parsing,
identity, media acquisition, and transcript publication remain internal
collaborators under `app/services/content/audiobook/`.

### Interface

Fixed routes are registered before legacy `/{book_id}` routes:

- `POST /api/content/audiobook/feeds/preview`
- `POST /api/content/audiobook/subscriptions`
- `DELETE /api/content/audiobook/subscriptions/{feed_id}`
- `POST /api/content/audiobook/feeds/{feed_id}/refresh`
- `GET /api/content/audiobook/library`
- `GET /api/content/audiobook/books/{book_id}`
- chapter transcript, prepare-download, media-access, and audio routes under
  `/api/content/audiobook/books/{book_id}/chapters/{track_id}/...`

Preview is not acceptance. Subscribe sends the signed preview token; acceptance
refetches and verifies the material revision and redirect-final identity before
publishing membership. Duplicate subscription returns the existing edition.
Only public HTTP(S) feeds are supported. Embedded credentials, unsafe literal
hosts, unsafe redirects, malformed/oversized documents, conflicting duplicate
identities, and feeds without supported audio fail closed.

The parser prefers a complete, unique explicit episode-number ordering;
otherwise it preserves document order. It never sorts audiobook chapters by
publication date. GUID is matched only inside its feed. Without GUID, persisted
enclosure identity is used. Title, duration, publication date, and array
position are not sufficient identity. Removed chapters are tombstoned and a
new chapter never reuses a retired ordinal.

Automatic refresh polls on the configured scheduler but each successfully
reconciled feed is due at most once per 24 hours by default. Conditional ETag /
Last-Modified requests and durable leases prevent workers from reconciling one
feed concurrently. Network and parsing occur outside database transactions;
the short write phase rechecks the lease/generation.

Configuration:

- `AUDIOBOOK_RSS_AUTO_REFRESH_ENABLED`
- `AUDIOBOOK_RSS_AUTO_REFRESH_INTERVAL_SECONDS`
- `AUDIOBOOK_RSS_AUTO_REFRESH_STARTUP_DELAY_SECONDS`
- `AUDIOBOOK_RSS_ACQUISITION_CONCURRENCY` (default `2`)
- `AUDIOBOOK_RSS_ACQUISITION_MAX_QUEUED` (default `8`)
- `AUDIOBOOK_RSS_ACQUISITION_QUEUE_TIMEOUT_SECONDS` (default `30`)
- `AUDIOBOOK_RSS_AUDIO_MAX_BYTES` (default `2 GiB`)
- `AUDIOBOOK_RSS_AUDIO_CACHE_MAX_BYTES` (default `20 GiB`)
- `AUDIOBOOK_RSS_AUDIO_CACHE_MIN_RETENTION_SECONDS` (default `7 days`)
- `AUDIOBOOK_RSS_ACQUISITION_LEASE_SECONDS` (default `30 minutes`)

The composed library response is paginated as
`{ items, total, limit, offset }`. Merge client cards by `catalog_key`, not bare
book ID: local and remote content planes may legitimately expose the same ID.
Retained download manifests enrich only the matching nonlocal card and can
reconstruct an unsubscribed/offline card.

## Exact Media and Streaming

`audio_asset_service.py` acquires an RSS resource into an owned temporary file,
validates the complete transfer, computes SHA-256, and atomically publishes an
immutable `AudiobookAudioAsset`. `AudiobookAudioSource` separately associates
verified source revisions with that exact asset, including changed validators
that still yield identical bytes. It bounds both active and waiting work,
acquires admission before claiming a durable lease, and uses duplicate-publication
recovery, stale-work cleanup, and a storage budget. Never publish a ready asset from a partial file or from a manifest row
alone.

Important invariants:

- Enclosure length and upstream validators are hints, not exact-byte identity.
- Explicit client download preparation returns a positive exact
  `content_length` and SHA-256 media revision. Missing, invalid, oversized, or
  mismatched length is a verification failure on Web, Desktop, and Mobile.
- Interrupted staging files are discarded; they are not resumable proof.
- An exact duplicate race reuses the winning immutable publication.
- Active streams/transcription pin their asset. LRU eviction removes only
  unpinned old assets with no published transcript dependency.
- Reacquisition must hash to the requested revision. New bytes at the same URL
  cannot inherit an old transcript.

Playback tokens are expiring capabilities, never persistence identity. Live
streaming and prepared exact media preserve `HEAD`, single-range `206`,
`Content-Range`, and unsatisfied `416`. Authorization resolves the requested
book and stable chapter; callers cannot provide an arbitrary proxy URL or local
path.

## Shared Prepared Transcripts

`prepared_transcript_service.py` publishes immutable trusted transcript facts
for an authorized RSS edition, stable chapter, and exact media SHA-256. The
publication is shared with other authorized subscribers; requester/job identity
and provider diagnostics remain private.

- Existing ready publication is authoritative. Recheck exact-media publication
  after acquisition, and write new subtitle candidates to private unique paths.
  A losing publisher cannot overwrite the winner's bytes; regeneration requires
  a separate maintenance contract.
- Queued or failed replacement work does not hide the previous good
  publication.
- A subscriber may observe shared generating/ready state but may only read a
  transcription job that they requested.
- Client-supplied hashes or timed segments cannot create a shared publication.
- Retained transcript snapshots are copied into the explicit-download manifest
  and stay usable offline even if the server asset cache is later evicted.
- Local/operator subtitle publication keeps its existing rules; do not migrate
  those files into RSS tables just for symmetry.

Clients project accepted transcription and download work through the shared
Audiobook Current Activity task store. Tasks are filtered by admitted
account/platform, and private `ownerScope` is stripped before publication.
Temporary polling/authority failure retains an accepted task; terminal or
cancelled work removes it.

## Playback Ownership and UI

### Web/Desktop

`AudiobookPlaybackProvider` owns one app-lived `HTMLAudioElement`; Book Details
selects chapters but does not own physical playback. Playback survives route
unmount, auto-advances by stable `track_id`, checkpoints local-first progress,
renews expiring live media access, resolves retained media first, and stops with
an explicit unavailable-next state when the next chapter is not offline.

`WebAudioOwnership` arbitrates Podcast normal playback, audiobook normal
playback, and Intensive Listening with monotonic generations. Replacement is
published before the displaced owner is stopped. A late release from an old
lease cannot clear or revive the new owner. Intensive takeover pauses normal
playback; leaving Intensive may restore owner visibility but never implicitly
restarts audio. Only the current ownership generation installs Media Session
handlers and metadata; inactive providers cannot erase successor controls.

Metadata and media resolution honor explicit Desktop `origin=local`. The local
adapter must not fall back to a same-ID remote book. API shapes come from the
shared API package; Web/Desktop retain their transport adapters.

The persistent audiobook player bar remains available outside Book Details.
Book Details is cover-first and owns the Chapters panel. Keep Subscribed, Play,
Download all, and Remove downloads in one stable toolbar. Play, Download, and
Remove are icon-only with accessible names/tooltips. There is no separate
Downloads page. Web dialogs use `useModalFocus`; visuals use semantic design
tokens.

Audiobook speed is stored under `audiobook_playback_rate_v1`. It is seeded once
from the Podcast setting only when no audiobook value exists; later changes do
not mutate Podcast speed.

### Mobile

`AudiobookPlaybackService` is the app-lived normal-listening owner.
`MobileAudioOwnership` fences normal Podcast, normal audiobook, and Intensive
owners with generations. Account/runtime retirement synchronously withdraws
UI, native cache, playback, and Current Activity admission before asynchronous
old-scope cleanup completes.

- Android uses the existing Media3 foreground service with
  `mediaKind="audiobook_chapter"`, opaque `mediaId`, stable chapter/book
  identity, exact `mediaRevision`, clipping offsets, metadata, and an
  account-scoped cache key. The app-lived service replenishes bounded ordered
  lookahead on chapter transitions, rather than limiting a book to its initial
  window. Native playback consumes admitted queue entries while JS is suspended.
  Missing next chapters stop advancement; they are not filtered into silent skips.
- Native audiobook progress facts are durable per account/book. JS stages each
  fact into the ordinary audiobook progress outbox before acknowledging the
  native ledger. A fact for another account remains pending.
- Podcast Media3 cache/session-v2 identity remains byte-compatible and is not
  routed through audiobook persistence.
- iOS and non-Media3 fallback use app-lived `expo-audio`, lock-screen metadata,
  background audio mode, chapter-relative clipping, periodic checkpoints, and
  queue transition callbacks. Real unattended iOS background auto-next remains
  a physical-device release qualification item; do not infer it from unit tests.

The Mobile Book Details screen is cover-first with one stable toolbar and a
Chapters bottom sheet. Chapter lists own per-item/bulk download status, cancel,
retry, and removal. Intensive remains route-owned, starts masked, keeps bookmark
actions hidden until reveal, and shares symmetric Podcast-derived transport
controls without gaining Podcast Clip Plans or Live CC.

## Explicit Downloads and Offline Admission

Audio payloads, retained metadata/cover/transcript, progress outbox, and learning
outbox have separate ownership. **Remove downloads** deletes only managed audio
and retained media snapshots. It must not delete subscription, progress, Study
Basket state, tombstones, or history.

Every completed manifest is versioned and contains the verified owner scope,
book/stable chapter identity, source revision, exact media revision, positive
size, storage handle, chapter range, retained metadata/cover, and optional
matching transcript snapshot. Retain edition order and the next stable chapter ID
so a partial offline snapshot cannot silently skip a missing middle chapter.
Never persist bearer tokens or signed media URLs.

A verified `ExplicitDownloadOwnerBinding` admits retained local content. Lease
expiry, network loss, backend outage, and token refresh failure do not revoke
that binding. Explicit logout, account removal/switch, owner-record corruption,
or runtime mismatch withdraws admission immediately and fails closed. The
binding is not authentication and cannot authorize new server operations.

- Web/PWA uses Cache Storage for payloads and IndexedDB for manifests, progress,
  and learning outboxes. `audiobook-offline-worker.js` admits one owner, supports
  `HEAD`/ranges, and serves only admitted completed records.
- Desktop uses the Electron main process for streaming download/hash/publication
  and `lumoralingo-audiobook://download/...` for retained playback. Large bytes
  never cross IPC as base64. See [Desktop Runtime](desktop-runtime-release.md).
- Mobile uses account-hashed app document directories and atomic JSON indexes.
  Publication happens only after exact size/hash verification; index failure
  removes the newly published payload. Disk-first Library, Book Details, and
  progress queries use `networkMode: "always"`; optional server work cannot gate
  cold-offline reads.

Every final publication rechecks owner/runtime generation inside serialized
storage work, including after awaited metadata retention and native renames.
Download completion cannot clear a revoked admission binding. Desktop retirement
also invalidates pending protocol responses and destroys active retained streams.

A retained download can remain playable after unsubscribe or feed removal.
Explicit removal validates that the target belongs to the managed root and
releases active ownership first. Stale devices cannot resurrect a removed
learning item without an explicit revival mutation.

## Progress and Chapter Learning

Progress is local-first. Web IndexedDB and Mobile `progress-v1.json` durably
stage an event before sending it. Each request carries stable chapter identity,
exact media evidence, an idempotent `progress_event_id`, and optional
`if_updated_at` basis.

Backend writes are transaction-serialized (PostgreSQL advisory lock; SQLite
early write transaction). Replaying an event is idempotent. Rewinds are valid.
A stale conditional write yields an explicit conflict containing both cursors;
the UI asks which position to use instead of choosing the furthest timestamp.
Late ACKs cannot erase a newer staged mutation. Routine checkpoints retain an
unresolved conflict without adopting its server basis; only an explicit user
choice resumes synchronization.

Audiobook Study Basket scope is built from account, content origin, book ID, and
stable `track_id`. Media/transcript revisions and timing/text snapshots are item
evidence, not durable chapter identity. Audiobook mutations are versioned and
idempotent, merge additions, preserve explicit tombstones, and require explicit
revival after removal. Mutation receipts are bounded to 128 and tombstones to
50,000. Tombstones require explicit revival even at an equal or newer mutation
basis. Merge and locking rules live in `app/services/learning/study_basket_service.py`,
not the HTTP router. Podcast retains its existing full-state Study Basket contract.

Web stores audiobook learning state in its dedicated `STUDY_STORE`; Mobile uses
`learning-v1.json`. Both stores survive download removal and merge asynchronous
hydration without erasing edits made while hydration was in flight.

## Current Activity

Audiobook playback publishes a domain-owned Current Activity contribution with:

- `resource.id = track_id`;
- `resource.sourceId = book_id`;
- explicit audiobook playback/background-task capabilities.

Never use display order as resource identity. Background task projection admits
only the active owner/platform and must not serialize owner scope. Download
stages are `preparing`, throttled `downloading`, and `saving`; task cleanup runs
in `finally`.

## Schema and Migration

Alembic revision `d1a4b7c9e203` adds RSS feed/alias/subscription state, progress
receipts, exact audio/transcript publication identity, and versioned Study
Basket fields. Desktop immutable local schema revision 9 adds the matching RSS
and `rss-audiobook-learning-v1` ledger entries without discarding legacy
learning data.

For API changes, edit Pydantic models first and follow the generated-contract
workflow in [API Client](api-client.md). Persistence changes must cover both
PostgreSQL and the Desktop local ledger; the default SQLite pytest setup is not
PostgreSQL concurrency evidence.

## Verification

Use [Backend Testing](backend-testing.md) for feed, persistence, and PostgreSQL
coverage; [Frontend And Mobile Testing](frontend-mobile-testing.md) for shared,
Web/PWA, and Mobile gates; and [Desktop Runtime](desktop-runtime-release.md) for
main-process storage and protocol checks. Apply the final touched-area gate from
[Post-Change Verification](post-change-verification.md). Native background and
visual qualification follows
[Mobile Podcast Android Media3 Automation](mobile-podcast-android-media3-automation.md).

## Troubleshooting

- **Wrong chapter after refresh:** inspect `track_id` and tombstone/reconciliation
  aliases. Never repair by persisting the current array index.
- **Transcript shown with wrong audio:** compare exact media revision. Source
  revision or URL equality is insufficient.
- **Download shown ready too early:** verify positive exact content length,
  SHA-256, atomic payload publication, then manifest/index commit in that order.
- **Download/library badge disagreement:** verify admitted account/backend owner
  scope before checking files.
- **Cross-account task or playback leak:** retire owner admission synchronously,
  then inspect generation guards on every late callback/publication.
- **Desktop retained file fails:** inspect main-process owner admission, hashed
  index, approved backend URL, range response, managed-root path/symlink checks,
  and startup orphan cleanup. Do not bypass with renderer filesystem access.
- **Mobile shared-file chapter jumps:** Media3 time is chapter-relative; Expo
  source time is absolute and must subtract `startTimeSeconds`.
- **Progress moved forward unexpectedly:** do not merge by max position. Preserve
  the rewind or surface the conditional conflict.
