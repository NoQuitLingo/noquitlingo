# Client Read Cache

This is the implementation contract for the rebuildable client read cache. See
`docs/plans/2026-09-07-sqlite-client-cache-implementation.md` for delivery status;
not every consumer is connected yet.

## Ownership

Settings use `createClientCacheControls` through the shared settings view model.
Usage is per current account and per domain, with two bounded disk workers;
unknown storage usage must not be reported as zero. Report payload/indexed image
bytes, not SQLite allocation or WAL file size. Display budgets are device-wide,
not per-account allocations. Confirmation captures a one-shot account lease before
the dialog opens; an A → B → A transition cancels it. Disposable cache cleanup must
preserve explicit downloads, unsynced outboxes and the local business database.
Runtime diagnostics contain only bounded domain counters and read durations; a
cache read duration includes awaited refresh and is not a first-paint benchmark.

Completed OCR reads use `readPageOcr`: publish validated local results through
`onCached`, but finish tracked jobs only through `onLive`. A network failure may
return a displayable old completion without indicating live job completion.
Readers own cancellation, foreground/reconnect refresh and the original seven-day
display expiry through `onExpired`; failed refresh never extends that age.
HTTP 409 / exact-revision replacement is a terminal withdrawal, like denial for
observer scheduling: invalidate durably with `revision-changed`, clear the visible
projection and wait for explicit retry. Do not treat it as ordinary mutation
invalidation, which causes manifest/OCR infinite refetch loops.

`packages/shared/src/clientCache/` owns explicit resource policies, scoped keys,
restore-before-refresh, request coalescing, validators and invalidation. Platforms
provide atomic storage adapters. React Query remains the live subscription layer
for its existing consumers; Web view-models may use the same `onCached` callback
without introducing another whole-app query provider purely for persistence.
Do not add a second whole-query persister or automatically cache every GET.
`useClientReadQuery` bridges existing React Query consumers: scope/resource keys,
cached publication, display expiry and denied-result clearing stay together.
`useClientReadModel` provides the same read lifecycle to views that do not have a
React Query provider; it retains only that view's current publication, not a second
response cache. `useWebClientReadModel` adds browser foreground/reconnect events.
Manual retry may force validation; focus and reconnect must not retry a confirmed
denial indefinitely. Mobile lifecycle wiring follows the installed SDK's
[Expo Network](https://docs.expo.dev/versions/latest/sdk/network/) and
[TanStack native focus model](https://tanstack.com/query/latest/docs/framework/react/react-native).

Desktop uses an Electron-owned cache SQLite file, distinct from the Python-owned
Local-Only business database. Mobile uses Expo SQLite without Python. Web uses
IndexedDB. Images are files / Cache Storage, never embedded base64 in JSON.
Existing highlight snapshots, explicit downloads, outboxes and media playback
caches retain their owners. Clearing read cache must never delete those stores.
Backend process caches retain the budgets and exclusions in
[Runtime Cache Diagnostics](runtime-cache-diagnostics.md).

## Identity And Access

- Scope is the normalized backend origin **and deployment base path**, plus the
  authenticated account ID or explicit local profile ID. Tokens are not IDs.
  This describes the cache identity, not a new deployment capability: current
  backend settings deliberately accept origins only (`validateBackendOriginInput`).
  Build scopes from the actual configured request base. Supporting path-prefixed
  deployments later requires coordinated API/WebSocket/media routing changes;
  never introduce it by changing only a cache key or stripping a path silently.
  Desktop Local-Only uses the installation's explicit profile identity and a
  stable local namespace, not the sidecar's restart-dependent loopback port.
- Resource keys include domain, representation schema, stable resource identity,
  and every response-varying parameter (including page/filter/locale/timezone).
  Domains project away bearer tokens and temporary signed URLs before persistence.
- A cached user is not online authority. Only an account previously verified on
  that exact backend with intact local token/identity binding can display protected
  cache while verification is pending or temporarily offline. The proposed offline
  display lease is 24 hours since the last successful account verification; expired
  leases require online verification. First sign-in always requires online auth.
- Confirmed invalid/revoked credentials stop protected display immediately. A
  transport/server failure is not logout. Server mutations retain normal auth and
  are not silently queued by this module. An auth lease is never refreshed by a
  cache hit. Auth integration must implement these transitions before enabling
  startup cached display.

## Initial Bounded Policies

Times are measured from successful validation, not access time. Reading stale
data does not extend its life. Retention may exceed display age to retain an ETag
for revalidation; retained but unshowable data is never published on network error.
All values are internal defaults, to be checked against the fixed acceptance corpus.

| Domain             | Fresh | Display old data | Retain | Entries | Bytes  | Single entry |
| ------------------ | ----- | ---------------- | ------ | ------- | ------ | ------------ |
| navigation         | 60 s  | 24 h             | 7 d    | 80      | 8 MiB  | 1 MiB        |
| podcast catalog    | 5 min | 24 h             | 7 d    | 120     | 12 MiB | 1 MiB        |
| player core        | 1 h   | 7 d              | 30 d   | 40      | 48 MiB | 4 MiB        |
| reading core       | 1 h   | 7 d              | 30 d   | 80      | 64 MiB | 4 MiB        |
| dictionary         | 24 h  | 7 d              | 30 d   | 300     | 16 MiB | 512 KiB      |
| statistics         | 60 s  | 24 h             | 7 d    | 80      | 8 MiB  | 1 MiB        |
| visual content     | 1 h   | 7 d              | 30 d   | 120     | 32 MiB | 2 MiB        |
| review preview     | 5 s   | 15 min           | 24 h   | 20      | 2 MiB  | 256 KiB      |
| user-state preview | 5 s   | 15 min           | 24 h   | 80      | 4 MiB  | 512 KiB      |

The total JSON budget across saved scopes is 192 MiB / 1,200 entries. Per-domain
budgets are also global across scopes so account switching cannot multiply them.
No eager whole-library restore. Paginated resources persist at most three pages
per query family; a changed first page invalidates later pages before publishing.
`CacheResource.page` uses a zero-based index; the other resource parameters must
describe the query family, not its page offset. Page 1/2 reads carry the first
page's `CacheReadResult.pageRevision`. Storage compares the head payload and
atomically assigns a monotonic per-scope revision, deletes old tail pages, and
rejects delayed writes carrying an old revision. The counter survives clear and
eviction. Page 3+ and tails without a validated head are online-only. UI pagination
owners must replace their in-memory tail when the first-page revision changes;
`useClientReadInfiniteQuery` publishes each eligible page during Query's sequential
refresh, truncates changed head/middle-page tails, and preserves the existing
query-key prefixes for focus/mutation refresh. Repeated list-end events join the
active fetch rather than canceling it. Display expiry truncates a contiguous
prefix; denied data stays hidden until an explicit retry.

A modified persisted middle page can change later offsets even if the head is
unchanged. Storage atomically discards that finite family (including the head
fence), returns the current network page without a revision, and rejects late
old-revision writes. Further pages remain online-only until a head read rebuilds
the family. This deliberately favors rebuilding a small prefix over displaying
mixed generations after restart; it is not a server-side snapshot/cursor protocol.

`bindClientReadQueryCache` is installed at the Mobile app owner and the explicit
Web Query client owner. Cache-backed queries carry bounded scope/domain metadata;
invalidation removes detached snapshots too, and scope changes remove old-account
queries. Mounted hooks own their visible reset/denial. This does not persist Query
state or clear unrelated Query owners. Non-Query Web hosts pass the owned client
to the shared hooks without introducing a new root provider/dependency.

Source-library directory/collection metadata, finite book pages and manual
classification hints are separate resources. The latter has the short
`user-state-preview` lease and never restores a running/queued/failed provider
job. Index jobs and organizer preview/apply remain online operations. Filtered
book-page requests must include `include_collections=true`: the backend needs it
to resolve collection membership; unfiltered pages use the lightweight false
form. Legacy DRM recognition retains only the fixed `index_error: "drm"` marker,
not converter messages, provider details or local paths. Web SourceLibrary and
Mobile nav Reading pagination and Mobile's dedicated Sources screen consume
these owners. The latter keeps only navigation/scroll preferences in its module
session, keyed by the actual backend/account cache scope; book payloads must not
be restored from an unscoped session variable. Index polling holds a stable
callback owner so a newly selected cache page cannot restart the poll cycle.
Retry targets the failed directory, page or state owner, including directory
failures that still have an eligible cached directory. Online shelf search
also keys its transient results/errors by actual scope and rejects old replies;
it is not a persisted all-search-results cache.
Binary media has separate budgets and is included in settings diagnostics; these
JSON limits do not claim to cap pre-existing media stores.

### Reading content and live state

`GET /api/content/reading/core` is the content-only EPUB/plain-text projection;
`GET /api/content/reading/state` is the independent no-store learning/cursor
projection. The legacy combined bundle remains available for consumers not yet
connected. Both endpoints apply the existing source access rules. A conditional
core request still checks access before returning 304; the ETag identifies the
wire representation, not authority to read it.

The new reader cache uses `readingCoreResource`: block/flat-sentence variants and
locale have distinct identities, and provider metadata passes an explicit
allowlist. Persisted data excludes resume/highlight/lookup/job state, credentials
and absolute machine paths. Relative package assets, semantic spans, anchors and
TOC survive restoration. Parser migration evidence stays on the server.

EPUB images rendered from these cores carry the artifact key as
`document_revision`, including Web/Mobile previews and image preloads. The asset
route checks access and the active key, releases its database connection, and
reads through a SHA-256-verified immutable archive snapshot. A stale key or
archive that cannot be verified returns 409 instead of returning another
revision's image. Reused snapshots contain already verified bytes, so even an
indistinguishable source replacement cannot change their contents.
Image responses are private/no-cache, not a public cross-account HTTP cache.
The snapshot mechanism is shared with PDF and preserves its lease/eviction
contracts; this is a bounded backend cache, not a client offline download.

Core and live state each attest both `requested_source_id` and the canonical
`id`, plus `core_revision`. An EPUB revision is the exact active parsed artifact;
plain text uses a deterministic title/body/block identity. Pairing uses all of
these fields (`readingStateMatchesCore`), not only a route ID. If activation
occurs during the core read, the live endpoint rejects mixed generations.
Artifact/serialization waits release the pooled read connection first. Live
state failures must not become a successful zero cursor or empty learning state.

`readReadingState` owns a cancellable 15-second no-store request, not a persistent
resource. `combineReadingCoreState` applies a matching live state and then pending
local progress explicitly bound to that canonical source. Never transplant a
legacy unit's pending raw index into a newly migrated unit; retain that outbox
record for the existing server migration owner. UI consumers must separately gate restoration/tracking/mutations
until the appropriate state is ready; a restored core alone is display data.
Do not reset an active learning session or seek position on background updates.
See the implementation plan for consumer integration and actual UI evidence.

`useReadingContentReadModel` exposes eligible `article` separately from
`stateReady`. Core and live state load independently (collocation bootstrap waits
for the bounded local-cursor read). Live/pending Query records are view-owned and
never durable; a new auth runtime epoch cannot reuse an earlier view's state as
permission to track. Revision repair is bounded to three distinct mismatched
pairs per view identity, with a direct retry after failure. Progress heartbeats
do not trigger another live read on every scroll event.

Mobile Reading uses `ReadingCacheBoundary` and `useCachedArticleReader`. The
read-only native preview has no learning, lookup, review-session or progress
callbacks. Only a matching live state plus a successful pending-store read mounts
the interactive reader. The entire boundary is keyed by backend/account, route
and tracking owner. Initial restore suppression is seeded once per interactive
authority owner, not again on an ordinary background state refresh. Losing
authority creates a new pending-store read after tracker cleanup, so a replacement
reader sees any just-saved dirty cursor instead of the previous Query snapshot. A transient failure
retains eligible text with retry; explicit access denial removes it.

Web Reading uses the imperative `loadReadingContent` adapter over the same
resource/state pairing. The early `onCore` publication mounts a read-only preview;
only the matched result starts the bound tracker or the existing review workspace.
Stop/enqueue the outgoing tracker before reading the replacement's canonical
pending cursor. Same-version background updates preserve the active tracker,
review session, block references and one-shot restore seed. The loader decorates
with the latest independently fetched wordbook, not its initial async closure.
The display deadline retires text even if transport is still pending. Explicit
denial clears the current document owner before an invalidation can queue a
refresh. Scope changes remount the workspace; StrictMode lifetime setup must run
before the bootstrap effect starts its guarded read.

The virtual text renderer's first `initialTopMostItemIndex` must use the same
center alignment as its explicit resume scroll. Otherwise Virtuoso's deferred
initial positioning can overwrite the restored sentence after it was centered.
Web image-page adjacent loading and both Sentence Study entries also use this
content contract. Study completion summaries and legacy source-ID outbox replay
remain separate contracts; a working Reading entry does not prove those paths.

The bound Reading tracker freezes its pending-store account/backend key before
async work and uses the API runtime's ABA-safe guard. Debounce, immediate flush
and cleanup enqueue business progress locally before waiting behind older HTTP
writes; this is not a per-scroll synchronous disk write. Local storage operations
serialize per key across tracker instances. A successful request acknowledges
only its exact raw receipt, so a late reply cannot delete a newer pending cursor.
HTTP writes have a 15-second deadline; auth/conflict/rate-limit failures retain
unacknowledged progress. Current-owner progress/activity 401/403 responses also
retire protected readable content; they do not delete the pending cursor. Writer
authority includes the exact live owner, not just an equal scope/source string,
so restoring permission cannot revive old callbacks. A denial remains latched
during an explicit retry until the fresh reads settle, preventing an old Query
error from cancelling that retry. Cache eviction and cache-clear UI must never delete this
outbox. Missing/failed storage must not be treated as an empty pending cursor.

`GET /api/content/progress/resolve` is a live, no-store, **read-only** resolution
of an EPUB/plain-text pending anchor. It reuses the indexed migration/access owner
with provider fallback and index refresh disabled. It returns the actual canonical
unit/anchor, total, current user progress, and separate opaque content/progress
versions. The default target for an old chapter without an anchor may differ from
the target of its pending anchor after a split; clients must not copy coordinates
to the default core. Resolving is not permission to perform an unconditional PUT.
Conditional replay and publication concurrency still need their own integration
and verification before legacy replay can be called complete.

`listReadingProgressOutbox` enumerates an explicitly supplied platform key list
within the immutable binding's exact account/backend prefix, with bounded disk
pages (follow `nextCursor`). It reports malformed keys/rows without deleting them,
waits behind per-key writes, and rejects disk/retired-owner failures rather than
returning an empty outbox. Receipts retain saved time/write identity and optional
document revision; their request is captured before asynchronous persistence.
Reading cache expiry/clear must not touch this business store. The replay owner
must consider all mapped candidates and newer canonical receipts, not just the
requested/current two keys. This enumerator does not itself upload or acknowledge.

`playerCoreResource` is the shared podcast/audiobook transcript and track-list
projection. It validates canonical bundle IDs (`podcast:{id}` and
`audiobook:{book}:{track}`) and never saves cursors, provider jobs or podcast
playback URLs. Audiobook audio routes must be canonical relative track routes,
with only an optional cue fragment; loopback ports and filesystem paths are not
persisted. The Web unified player probes the existing local audiobook content
plane before enabling remote restoration. Local responses remain live and are
not persisted with their temporary port. Both unified players restore subtitles
independently of live playback metadata; explicitly owned podcast downloads do
not wait for remote metadata. Cursor reads are separately cancellable. A missing
cursor must not consume the one-shot resume seek as though zero was authoritative.
External live-owner denials call `invalidateScope(..., reason)`, which fences
visible projections before asynchronous disk cleanup. Transient refresh/playback
failures retain eligible subtitles and offer a localized retry.
Mobile transcript visibility changes preserve the mounted text renderer. Clear a
masked row's accessibility label with an explicit empty string when showing or
peeking at it: the pinned Android React Native view manager does not clear an old
native content description when `accessibilityLabel` becomes undefined. Verify
the native accessibility tree as well as the visual veil's removal.

Web and Mobile's separate audiobook pages also consume this core. The native
audio instance is keyed by scoped media identity/URL, not the subtitle object;
background content changes must not recreate or reseek it. Progress stays live,
scoped and cancellable, and an uninitialized/unloaded player cannot write a zero
cursor during teardown. Cross-account teardown must not write into the new scope.

`useAudiobookSubtitleUpdates` separately reads live task status and the provider's
opaque `subtitle_revision` on entry/focus, polls active jobs every five seconds,
and stops polling after completion/failure. Accepted transcription commands only
restart status polling. A different revision force-refreshes the observing core
in place once, retaining eligible old subtitles during a slow/failed refresh;
matching revisions never force a full transcript read on every restart. The
status body is projected and never persisted. Confirmed access denial still
clears protected core; retry resets the status-attempt fence. Web Local-Only uses
its existing local content owner for updates; a distinct local content plane must
not query/command a same-ID remote book. Podcast caption/review integration has
its own contracts below; audiobook verification alone does not cover those paths.

The cover/thumbnail file cache has an initial all-account budget of 128 MiB / 600
files, at most 8 MiB per image and one additional staging file during publication.
Native PDF/Comic full-page rasters use the same bounded media machinery with a
separate `page-images` owner: 256 MiB / 128 files, 16 MiB per image, two concurrent
downloads, and the same freshness/display/retention deadlines. These initial
budgets are not measured performance claims. The private page-image index/files
live under `cacheDirectory/client-page-images/`, never the cover directory,
explicit downloads, or business database. Only exact-revision backend `pages/N`
assets are eligible; hashed identity contains source, page and document revision,
not tokens, retry counters or signed URLs. Expo Image may retain scoped decoded
memory only; native disk persistence and adjacent-page prefetch belong to this
owner. Account removal and visual-content cleanup must include both image stores,
including when no reader is mounted. A version conflict removes the displayed
old page and requires document recovery; it is not a transient stale-image hit.
An admitted cache scope may resolve a local page while the separate direct-image
token loader is still refreshing. Do not gate cache lookup or adjacent-page
prefetch on that token. The media owner's HTTP transport still uses AuthService;
protected Expo network fallback is withheld until its token/header is available.
Confirmed authorization denial still revokes the cached page immediately.
The page store's first initialization retires Expo's legacy app-private image disk
cache once, using a dedicated MMKV migration marker. This only clears disposable
Expo images, not explicit files/downloads or Media3 playback cache. Do not set the
marker after a false native result (Android Activity missing), timeout, or failure;
retry through the bounded lazy storage opener. New page assets never enter that
old disk cache. Reclaiming old cached images can require their next online reload.
Its independent index records opaque file IDs, byte size, MIME and validators;
credential-free resource descriptors are SHA-256 hashed before indexing. It uses
24-hour freshness, seven-day display and 30-day retention limits. These are
engineering defaults, not yet measured device-performance claims. Only raster
image signatures are accepted; HTML/JSON error bodies and SVG are not persisted.
Platform file adapters must stay within their exclusive cache root. Atomic file
publication precedes the index transaction; orphan/staging cleanup runs before
and after writes. Failed orphan cleanup stops new persistence, not online display.
The index's generation survives clear and rejects late downloads. File deletion
by the OS is a cache miss, not a valid 304 entity. This layer never owns downloaded
audio/documents, playback caches, or the native player's stable HTTP artwork URL.
Web wraps file/index operations in one application-named exclusive
[Web Lock](https://www.w3.org/TR/web-locks/), including repair, so another tab cannot
delete a just-published file before its index commits. Unsupported/blocked storage
falls back to ordinary online images; do not use an unsafe unlocked substitute.
`createClientCacheRuntime` ties image eligibility to the JSON cache account scope.
Whole-account/catalog cleanup finishes media deletion before JSON invalidation
is broadcast to peers; peer owners only fence live requests, avoiding recursive
deletion. Image-specific denial/no-store invalidates only that resource, not all
other covers. Media invalidation has its own post-commit peer notification (Web
BroadcastChannel / trusted Desktop IPC), carrying only scope, hashed key and a
fixed denial reason. Peers remove a denied visible image immediately without
echoing the event or automatically retrying it. Progress-only mutations do not flush covers. Failed file cleanup makes
the combined clear fail rather than claiming all read cache was removed.

Desktop serves cover files through the separate `lumoralingo-cover://image/`
scheme and accepts only opaque raster filenames under `cache/client-media/files`.
It does not widen the existing audio protocol or user-approved file IPC roots.
The main-process index is `cache/client-media/media-index.sqlite`; Mobile uses
`cacheDirectory/client-media/media-index.sqlite` with the same private single-
connection transaction driver policy. The JSON and media schema owners verify
their separate SQLite application IDs before changing journal mode.

Native cache journal selection uses the actual Expo connection's
`sqlite_version()`, not Python, Node or the device OS version. The pinned
`expo-sqlite@57.0.2` vendors SQLite 3.50.3, before the
[WAL-reset fix](https://www.sqlite.org/wal.html#walreset_bug). Use WAL/NORMAL only
on 3.51.3 or newer, or the fixed 3.50.7/3.44.6 maintenance branches. Older or
unrecognized native versions use DELETE/FULL for these three disposable cache
databases; a single connection alone is not a permanent WAL-version guarantee.
Verify the selected mode was applied, close failed opens and retain the normal
online fallback. Let SQLite checkpoint/convert an existing owned WAL database;
never remove its side files manually. This is neither an engine upgrade nor a
change to downloaded media, MMKV business outboxes or Python's Local-Only database.
Test retained rows across mode transition and restart on an actual native build.

### Dictionary representation boundary

`resources/dictionary.ts` defines the source catalogue and finite recent canonical
lookup representations. Web and Mobile lookup wrappers inject the same cached
reader into `useWordExplainer`; Web uses its authenticated transport (including
Local-Only profile headers), and Mobile uses the native authenticated transport.
Entry projections retain rendered canonical definitions, examples, usage notes,
forms, phrases and safe resource references; they exclude HTML, compiler audit
metadata, filesystem paths, signed URLs and arbitrary coverage payloads. Resource
keys include the exact term and ordered explicit source selection; an omitted
selection uses the server's defaults. Source selection remains separate from UI
and explanation locale. No context sentence or AI response belongs in this cache.

`artifact_version` is a format version (the current compilers write `1`), not a
content revision or an immutable-cache guarantee. Lookup record hashes and any
conditional HTTP validators are preserved, with the bounded dictionary policy
and mutation invalidation still required. A transient `unavailable` source-list
response must not replace a usable catalogue with an authoritative empty list.
`observeDictionaryLookup` owns only one visible lookup, not persistence or AI.
Restored source configuration starts phrase/keyword reads before source validation
finishes. A changed configuration cancels the old term group and immediately
withdraws its visible definitions. Phrase preference, per-source keyword fallback
and the existing bounded heuristic fallback stay in the shared model. Source and
term display leases are combined conservatively; refresh does not extend them.
Denial stops automatic retries; scope changes permanently retire the old owner
and close its Inspector. Focus/reconnect notifications share a 30-second debounce.
The hook also subscribes before the deferred lookup timer fires: switching account
or backend during that window cancels the pending intent, context and AI even
though no dictionary read observer exists yet, including an A → B → A switch.

Lookup logging is a separate effect keyed by the user lookup, not by cache/source
updates. Cache restoration, domain invalidation and explicit dictionary retries
do not write another log or start AI. Slow logging no longer keeps definitions in
the loading state: both Inspectors render restored data even while `isInspecting`
still gates history behind the pending log. History reads start only after the log
settles, so a fast cache hit cannot hide the just-recorded lookup. Cancelled Web
history reads release their start key for subsequent refresh. Local-Only retains
its existing local learning event owner.
Both Inspectors keep usable saved definitions visible during refresh and show a
safe, directly actionable retry on failure. Transport failure is not displayed as
an instruction to configure a missing dictionary or as an authoritative word miss.
The API/source adapter tests are not substitutes for actual rendered verification.

### Statistics representation boundary

Totals, comprehension counts, selected-period details and the annual heatmap are
independent reads. A slow optional profile must not block restored totals. The
statistics policy applies to canonical numeric fields and stable ranking artwork;
raw diagnostic warnings, user identifiers and unused recommendation text do not
belong in these snapshots. A detail response with `meta.db_error` is unavailable,
not an authoritative all-zero replacement.
The server returns a safe 503 for failed totals/detail reads and does not populate
its result cache. Its representation version retires legacy all-zero failure
responses; an actually empty successful aggregate remains valid data.

Window keys include days, granularity and the calendar date. Details include the
resolved IANA timezone; summary totals retain the backend's UTC rolling-window
semantics rather than claiming a timezone parameter that endpoint does not accept.
The calendar owner checks the device timezone/date while focused and immediately
on foreground/reconnect. Machine date keys use the i18n formatting boundary's
Gregorian/ASCII calendar helper, never a localized display string. Range changes must not remount the independent annual
grid. Successful learning writes and Reading outbox replay invalidate statistics
even when the screen is unmounted; a restored snapshot is display-only. Voice
heartbeat/end writes also invalidate client statistics. The backend bumps its
user-scoped `stats` version only after committing active-time updates; an empty
heartbeat or a counts-only heartbeat does not change the time aggregates.

### Review Hub preview boundary

Sentence, Reading and Podcast landing-page previews use independent bounded
`review-preview` resources (5 seconds fresh / 15 minutes display / 24 hours
retention). Persist only counts, preview identity/text and safe cover metadata;
never persist due dates, FSRS state, review targets, session progress, playback
assets or pending/failed upload status. Unknown or expired data is not zero due
and must not produce an all-clear screen.

Podcast sync counts remain a live read independent of preview restoration. Do
not await the upload outbox before showing cached previews. Starting Reading or
choosing Podcast's current queue re-reads the business endpoint without cached
fallback and is fenced against account changes. Sentence's destination reads its
own business queue. No preview starts a session or submits a Rating.

## Atomic Storage And Races

Adapters read the scope/domain generation and entry in one transaction. Writes
compare that generation and enforce entry/domain/global quotas atomically.
Selected-domain invalidation cancels and durably fences only those domains: a
progress/statistics mutation must not abort or obsolete a subtitle refresh. Whole
scope clear increments every admitted domain's tombstone. Canonical keys supply
the domain even for cold misses; legacy opaque storage keys retain conservative
whole-scope fencing. Domain tombstone identities use canonical printable-ASCII
JSON, never a leading NUL: the pinned Android Expo JNI string converter uses
`NewStringUTF(...c_str())` before SQLite binding, which truncates NUL-prefixed
identities to the same empty string. A successful unrelated-domain clear can
then obsolete an active navigation write. SQLite's own length-aware bind cannot
repair strings already truncated by the bridge.
Storage version 4 rebuilds only disposable JSON entries and advances retained
tombstones, including legacy/empty and cold-read tombstones, to fence old writers.
Media files/indexes, explicit downloads and business stores are unaffected.
Keep generations for empty
scopes so late writes cannot recreate removed-account data. Multi-tab/window
adapters notify peers, which cancel only affected requests and refresh consumers.
Peer notifications include the affected domains and confirmed denial reason.
A peer denial clears display without an automatic refresh or rebroadcast, so two
windows cannot turn a 403 into an invalidation/retry loop. Manual retry is allowed.

Network and large-file operations never run inside storage transactions. Cache
write/read/quota failures degrade to online reads; a successful server response
must remain usable if persistence fails. Domain validators reject corrupt/schema
mismatched entries. Late disk/network results are discarded on scope changes,
invalidation and clearing, including clear while a write is in progress.
Opening storage retries on a subsequent read after a 30-second failure backoff;
one transient native/IndexedDB open failure must not disable persistence for the
whole runtime. Keep peer subscriptions attached after recovery. Explicit JSON
requests have a 15-second deadline including body parsing and release their
concurrency slots on timeout; parent cancellation remains an obsolete read.
Opened-storage operations share a two-second queue-and-execution UI deadline,
with at most eight still-running native operations and 64 FIFO waiting items per
owner. Healthy multi-cover bursts wait for a slot instead of immediately skipping
local storage. Full/expired/cancelled waiting work is explicitly classified as
not started, removed from the queue and never executed later. Queued reads/writes
carry their owner's abort signal and recheck scope/epoch at actual start. Admission
failure cannot quarantine persistence as an uncertain write. A timed-out started
operation retains its slot until native settlement; late URI results are released.
A timed-out write quarantines that
scope's persistence until a successful clear; its eventual completion cannot
overwrite a newer cached result. Online results still display, while a failed
usage/clear reports failure instead of claiming zero bytes or successful cleanup.
Once a media commit has settled, failure of its following read is not an unknown
write and must not quarantine the scope. Denial/no-store/clear failures retain
their separate fail-closed rules.

JSON reads waiting for a scope clear must observe the latest queued clear, not
only the tail captured when the read began. The entire queue wait shares one
two-second budget; appending a clear does not restart it. If that wait expires,
only this read falls back to network-only operation, without restoring or writing
disk data. Expiry never removes failed-clear quarantine: persistence becomes
eligible again only after the owner's successful recovery clear. Cancellation,
scope change and ABA retire the waiting read. Every exit clears its timer and
leaves no background read task following the queue or persisting a late result;
the clear operations themselves remain owned by the invalidation owner.

If recovery widens a selected-domain clear to the full scope, cancellation and
consumer invalidation must widen with the actual durable generation change.
This also applies when an earlier queued clear fails after the next clear was
requested. Otherwise an unrelated retained navigation refresh can receive HTTP
200 but fail its old-generation commit without its live owner restarting.
Ordinary successful selected-domain clears remain narrow.
When the recovery also carries a narrow denial, first publish/persist that denial
for its original domains, then perform the wider cleanup without a denial reason.
Peers must not latch unrelated resources as forbidden. Both steps share the
existing storage deadline; a timed-out first step cannot later launch the second,
and either step's failure retains persistence quarantine.

The same latest-tail contract applies to media reads. Key-specific image clears
cancel only matching flights, so an unrelated image read can remain active while
multiple clears are queued for its scope. It must wait for the latest clear tail
within the same single two-second budget before restoring durable metadata or
capturing a write generation. Timeout, failed-clear quarantine, cancellation and
scope/ABA retirement follow the JSON rules above; successful recovery stays with
the clear owner. This does not change explicit-download ownership or cleanup.

An image's `no-store` response joins that same key-clear tail without cancelling
its own valid online result. Both initial reads and commits check the latest tail
and admit storage in the same synchronous step; yielding between them can turn a
concurrent clear into an unnecessary network-only fallback. Waiting before a
commit never replaces its captured generation. A no-store caller waits at most
two seconds for cleanup, while the independent clear owner continues withdrawing
the old entity. A successful clear releases only its own temporary block; an
independent uncertain write remains quarantined until a successful full-scope
recovery clear. Other cacheable covers must not lose persistence simply because
one image is no-store.

Conditional sources return explicit 200/304 variants. ETags are opaque, not
monotonic versions. A 304 with no valid local entity triggers one unconditional
read. A second unusable 304 is an error, not empty success. 401/403 prohibit stale
fallback; 404/410 invalidate the deleted resource. An expired or invalid entry may
not replace new data or resurrect a deleted item. Domain user-state overlays must
not be stored as immutable chapter/transcript content.

## Mutation Ownership

`AuthService.authFetch` publishes a body-free successful-write notification for
non-stream responses, including direct FormData callers. It captures the request's
session scope before awaiting transport; a late commit during account switching
invalidates that old account, not the active one. Cache failure cannot change the
success of a committed mutation. The explicit map in `mutationInvalidation.ts`
selects affected domains; batch query POSTs, AI previews and generation are not
blanket invalidations. Runtime owners install the subscriber even when pages are
unmounted. Existing progress events remain valid for local/outbox-driven changes.

`POST /api/shelf/items/{id}/open` only resolves an existing item's route after
access/mode checks. It is not a content mutation: preserve other books' cores,
manifests, covers and page images on open, including late responses from a retired
account. Actual prepare/download/index changes retain their explicit invalidation
rules. Cover this through the installed mutation subscriber and media runtime,
not only a URL-to-domain unit assertion.

A stream's 200 headers and a queued job are not completion. Streaming/job owners
must publish after a confirmed terminal success (Web OPML does this at `complete`)
using the scope captured when work began. Polling/job consumers still need their
own completion integration; the generic write observer does not pretend to observe
a future background job result.

## Connected Catalog Consumers

### Visual document directories

`pdfManifestResource` and `comicManifestResource` share the visual-content budget
but have separate representation keys. Keep exact SHA256 byte identity and
canonical opaque page references; do not persist archive paths, signed URLs,
annotations, provider capabilities/jobs or OCR inside the directory. Completed
OCR belongs to its own document/representation-version resource.

`useVisualDocumentReadModel` provides the shared directory-first/live-resume
coordination behind `usePdfReadModel` and `useComicReadModel`. Resume is neither
persisted nor inferred from missing/failed responses. Its confirmation is bound
to scope/source/revision. `canWrite` fences old callbacks after scope ABA, denial,
query failure and revision conflict; a response started before a file conflict
cannot renew permission. Explicit retry establishes a new confirmation. Consumer
navigation must not be overwritten by a late initial resume.

The Web Comic reader and Mobile's native Comic/PDF fallback use this model,
scope their UI lifetime to the document, and verify a failed image request's status before denying the directory or
offering version reload. Bound the entire status probe, including body
cancellation, to 15 seconds and abort it when its reader lifetime ends. A stalled
probe must release its single-flight slot so explicit image retry can verify a
later denial. Read only response status; do not surface backend failure text.
Image/manifest/progress denial withdraws display;
temporary failure retains eligible directory content. This is not a claim that
Comic page images, completed OCR or the native reader are already fully offline.

The native reader must not wait for MMKV mode preferences or live progress before
displaying an eligible directory. Mode lookup is independently bounded to two
seconds; a late preference cannot override a manually selected mode. Resume
failure never hydrates progress to zero. A confirmed late cursor may initialize
an untouched reader, but must not replace manual navigation. Programmatic scroll
restoration must not be recorded as user progress. Flush callbacks and OCR
pollers retire on scope/document replacement; progress/activity timers use the
current callbacks without teardown/reflush on every model render.
Account notifications must synchronously retire OCR publishers and cancel image
probes: a batched A→B→A can complete an old scan before React unmounts the old
reader. Comparing only the current scope string or waiting for cleanup is not
sufficient. Web and native readers follow the same rule. Completed live
OCR must match source, page and exact revision. Invalid OCR becomes an explicit
retry state, never an automatic repeated status request. Both paged and scroll
image failures need a direct retry action. These contracts also apply to the
native PDF fallback. The embedded PDF reader receives native account admission
through an immutable session/scope/source envelope instead of running another
browser login. Its manifest-first UI and native retirement contracts are described
in [PDF Runtime](pdf-runtime.md#native-hosted-reader-session). Its bounded storage
bridge shares the existing Expo SQLite owner and only accepts this session's
projected PDF manifest. An unavailable native bridge degrades to online reads,
never to a second WebView IndexedDB database.

Podcast subscription JSON is a single explicit `podcastSubscriptionsResource`
projection shared by Web Podcast Library, Mobile Podcast Home and Mobile nav's
podcast collection. It preserves structured artwork/version, removes credential
URLs and provider extras, and does not store playback state inside a feed core.
Mobile audiobook/visual collection summaries use the existing explicit navigation
resource too. Lists keep usable data visible while revalidating; confirmed denial
clears it. Feed episode pages use `usePodcastFeedReadModel`: stable metadata and
short-lived progress/subscription previews have separate projections, and only a
finite page prefix is durable. Web and Mobile feed actions resolve current episode data
before handing it to playback/download owners; explicit scoped downloads remain
available offline. Never seed autoplay queues with the list's preview defaults.
Opening an already-completed transcript from the Mobile feed is read-only
navigation: route directly to the scoped unified player without first resolving
live episode playback metadata. The player independently owns transcript cache
admission, expiry, revision validation and denial. This shortcut cannot start
audio, reuse preview progress or issue transcription; incomplete transcripts
still use the current-episode command path.

When an endpoint is projected into core and state with different lifetimes, declare
its sibling `denialDomains` explicitly. A 403/404 on the stale state projection
must retire the still-fresh core too, including detached Queries and other tabs.
This is a denial boundary, not broader normal mutation invalidation. Podcast feed
uses podcast-catalog/user-state-preview; source library uses navigation/user-state-preview.
Retained ETags may still be used after the display deadline; they never authorize
display until the server validates the representation.

Web feed details use the shared model with the Web-owned QueryClient and live-job
owner; no separate page-array authority. Playback/new downloads/transcription
resolve business metadata with a 15-second deadline and runtime/page guard.
The actual single-episode read is the shared POST batch API. Canonical owned
offline audio can start without a provider URL; Local-Only progress stays Python-owned.
Subscription actions obtain current RSS metadata before using credential-bearing URLs.

`usePodcastFeedJobs` reads live jobs independently, polls only active work, stops
automatic retries on failure and invalidates podcast catalog content when an
observed active task completes. It does not invalidate a player's readable core,
nor re-invalidate all content for an old completed task on every mount. Published
availability also works when another user produced the shared subtitles. It
discards provider messages and does not persist job payloads. A
newly mounted owner confirms current state before displaying an old Query result;
live-job failure must not block catalog pagination.

`usePodcastSubtitleUpdates` shares the live revision lifecycle with audiobook
updates. Each player checks the lightweight published version on mount/focus and
while its job is active; a catalog completion notification also rechecks it.
Revision mismatch forces an in-place content read only after an already-running
core refresh finishes. Same-revision reopens do not fetch the full subtitle body.
The batch response separates per-user jobs from authenticated shared episode
versions; jobs must not be used as the content revision. Empty/removed published
content retires its old core; playback/metadata denial also fences any pending
version callback. The status query itself is never persisted.

Web normal-playback prepared captions share `playerCoreResource`; there is no
episode-ID-only private transcript cache. Publish usable subtitles before waiting
for validation, fence late callbacks by scope and request, refresh active prepared
captions on domain invalidation, and enforce their display deadline independently
of transport completion. Do not persist realtime ASR output.

Web Podcast Review uses the same subtitle representation but keeps review items,
signals, sessions and ratings live. `usePodcastPlaybackSource` is the independent
audio owner shared with the unified player: probe explicit downloads first, then
obtain current playback metadata with cancellation and a deadline; own/release
Blob URLs. It does not read or write any progress. A review session must unmount
on a full backend/account scope change, and subtitle refresh must not restart it.

Mobile download-scope hooks must observe the active cache/account binding, not
only the server user ID or email: two backends can return the same user identity.
While a new persistence scope resolves, expose no previous account's badges or
download actions. Navigation changes can refresh this binding but are not its
authority.

`useMediaReadModel` owns a visible image's file-URI lease, display deadline and
account/denial transitions. Its expiry timer is independent of background request
completion. Web `CachedImage` admits lazy covers through IntersectionObserver;
its image box and alt semantics remain mounted, but the image is transparent
until its current URI has loaded successfully (or is already complete with a
nonzero natural width). Do not visibly render a source-less image while hashing
or reading local storage: Chromium can paint the broken-image/alt fallback even
without an image error event. Reset the presentation on URI loss/replacement and
decode failure; preserve caller styling once loaded. Test transient frames on
actual route re-entry as well as eventual decoding.
PodcastArtworkImage retains its three-image DOM admission queue. The native
`CachedCoverImage` uses Expo Image's memory-only policy with scope-aware cache and
recycling keys; the explicit scoped file service is its only persistent owner.
Mobile lifecycle refresh subscribes to the app root's Query focus/network owner,
not additional native listeners for every cover. Expo streaming fetch and native
storage loading remain lazy. Confirmed denial must not walk provider-URL fallbacks.

Connected image consumers include Web Home/source shelves/feed details/player
covers and Mobile Home/source shelves/review covers/PodcastArtworkImage. The
mobile old whole-Home nav cover prefetch/32-bit filename owner is removed. On media
store initialization, only the exact app-cache `nav-covers/` directory is retired;
its disposable images can be fetched again. Explicit downloads, document roots
and the overall cache directory are not cleanup targets. Cache failure keeps the
existing live image fallback. Content assets include the actual query-form
`/api/content/asset?source_id=...&path=...&document_revision=...`; descriptors retain
resource/revision parameters while dropping admitted fallback credentials and
Local-Only transport identity. Arbitrary signed CDN/discovery URLs are not made
durable by stripping their authentication.

## Verification And Diagnostics

Web continuous EPUB image-page reading stages adjacent sections through the same
`reading-core` resource (without sentence-study payloads). Never prefetch combined
user-state bundles. The staged section must match the open book's artifact version;
scope/runtime/unmount guards also cover late prefetch completion and navigation.
The workspace owns the minimum root/adjacent display deadline and retires the writer
before removing expired pages. Foreground/expiry refresh follows the tracker's
actual current unit, not the original route unit, so continuous reading does not
jump back to the first chapter. Same-version validation preserves section identity.
An image-page renderer's initial restore is one-shot per source/revision/seed:
appending cached sections must not restore again, while StrictMode cancellation
before restoration completes must allow the replacement effect to finish it.
When restoration already leaves the image reader at the scroll limit, a forward
wheel/touch can produce intent without another scroll event. Evaluate the
continuation threshold on that intent as well as on scroll; cached adjacent
content must still require genuine forward intent and trigger only once.

Sentence Study uses the sentence-array variant of the same core resource.
`loadSentenceStudyContent` joins the matched live Reading state with a no-store,
deadline-bounded study-progress read for the canonical unit. Never turn a failed
counter/cursor lookup into zero history. Web direct unit entry must not wait for
the book catalog; an early preview has no learning, progress, activity or AI
callbacks. Same-version background validation must not replace the running
session's counters or restore seed with a potentially older response.
`createReadingProgressWriter` persists each cursor in the existing account-bound
outbox before serial HTTP writes, then acknowledges only the exact receipt.
Retired cleanup may persist under its original scope but cannot send through a
new runtime. A mismatched canonical acknowledgement keeps the pending record;
it is not permission to transplant an old coordinate into a new unit.
Undo and advance update the owner's cursor synchronously before rendering;
exit queues its final receipt without awaiting transport. A late acknowledgement
from the retired session must not erase that final receipt. Expiry tests age only
the disposable content row: advancing the entire browser by seven days also
expires the independent auth-session lease and tests a different boundary.

Mobile's `SentenceStudyCacheBoundary` joins `useReadingContentReadModel` with a
per-view, canonical-ID/revision/epoch live-counter Query. The `useSentenceStudy`
interaction hook accepts confirmed content and an immutable progress binding;
it does not fetch its own initial content or replace failed progress with zero.
Key the interactive subtree by account/source/revision, preserve the running
session's seed across same-version revalidation, and render
`MobileReadingCachedPreview` without interaction callbacks before readiness.
Expiry retires the interactive owner and offers explicit retry; its dirty cursor
is not part of the disposable cache. Preserve Mobile's existing content-cursor
completion rule rather than adopting Web's separate history-merging rule.
`useSentenceStudySimplify` owns the native SSE connection, including credential
awaits, request replacement, reset/unmount, completion and errors. A disposed
request must neither reopen a connection nor publish an already-queued callback.
When faking time after cache construction in tests, inject `now: () => Date.now()`
so validation and UI expiry share the same clock rather than retaining a captured
real-clock function.

Completion summaries are a separate live read (`useSentenceStudyCompletion`),
not disposable cached content or a second learning mutation. Commit the completed
view when the last answer is saved; show loading/error plus direct summary retry,
never replay the answer or manufacture zero counts. Both API facades use no-store
and propagate errors. The shared reader validates canonical identity, typed rows
and per-record count consistency under a 15-second deadline. Summary counts are
not the distinct-sentence Progress counters: unclear count is the number of
`unclear_sentences` records (there is no backend `unclear_count` summary field).
Permission failures retire the bound content; exit/reset/unmount/owner replacement
abort or fence late results. Web preserves its local-profile auth facade. Only
validated results reach either completed stats view; the retry never restarts the
study owner or overwrites its current cursor.

Conditional Reading replay sends original coordinates plus a **durably frozen**
content/progress compare basis to `POST /api/content/progress/replay`; never retry
with an ordinary unconditional PUT or silently refresh the basis after failure.
An observed HTTP 409 is durably marked on that exact receipt. Refresh/reopen
surfaces the decision again without resending the rejected basis; only an
explicit local choice creates a new intent with a fresh comparison. A timeout
with unknown outcome remains eligible for an idempotent same-basis retry.
The server re-resolves under the book publication guard and atomically compares
the progress row (missing-row inserts use conflict-do-nothing). The same guard is
taken by EPUB publication after parsing and before the old-reference snapshot.
SQLite acquires the writer without committing an existing caller transaction;
PostgreSQL locks the SourceItem row, including when no progress exists yet.
Only current-position/cursor and the Local-Only business mutation outbox are
written, in one transaction. A same-version already-equal position is a no-op
acknowledgement; a conflicting position is retained for explicit resolution.
Real PostgreSQL tests live in `tests/integration/test_reading_progress_replay_postgres.py`:
run with `-m integration` and an explicit loopback `LUMORA_TEST_POSTGRES_URL`
whose database name contains `test` or `rehearsal`; they never use the application
database setting and create/drop only a random per-test schema.

`prepareReadingProgressReplay` keeps the basis in the original scoped business
outbox row using exact receipt comparison, preserving coordinates and write ID.
`replayReadingProgressReceipt` bounds each network request to 15 seconds and the
entire single-receipt operation (including disk) to 35 seconds. Retired, failed,
conflicting or mismatched acknowledgements cannot erase pending data or issue a
replacement unconditional write. This primitive does not select among aliases:
the caller must enumerate/group by the server-resolved target and coordinate
before enabling an interactive writer. Do not run network replay inside the
two-second local pending-reader callback or claim these primitives alone provide
automatic page replay.

`planReadingProgressReplay` follows every page of the current account/backend
outbox, recovers completed confirmations first, and asks the backend to map each
original EPUB/plain-text anchor. It has a 45-second overall bound and at most two
15-second mapping requests in flight; the first failure aborts its peer. A final
scope snapshot comparison rejects records inserted/changed during planning.
Canonical groups are separate: opening an explicit current unit must not redirect
to another group just because an old alias points there. Previously frozen
receipts never resolve a fresh compare basis. Counter ordering applies within a
runtime; missing/tied cross-runtime times, duplicate write identities, or an
older prepared member require explicit resolution. A local wall-clock timestamp
is not permission to replace an existing different server cursor: legacy records
without an observed remote basis report `remote-progress` even if their timestamp
looks newer. These conflict codes require localized, direct product actions;
automatic page coordination is not delivered by this planner alone.

The actual Web/Mobile Reading and Sentence Study entry owners call
`createReadingProgressPreparer` after publishing eligible content but before
mounting an interactive writer. It only selects the explicitly opened canonical
unit, re-enumerates after an ACK and has an 85-second total bound. Valid EPUB page
anchors remain with their image-reading owner; they are not sentence-replay
candidates and must not block unrelated prose progress. Preparation is separate
from the two-second local pending read. An existing interactive owner must retire
and stage its final dirty cursor before replacement preparation begins; a
same-version background refresh does not replay that still-active owner's work.

`ReadingProgressConflict` provides explicit server/device choices. Before either
choice it checks the full captured scope and freshly resolves every captured
alias, failing closed if an alias now belongs to another canonical unit. A device
choice is a new write ID with a newly frozen basis and original coordinates,
never an ordinary PUT. A server choice persists a validated version-2 `remote`
decision in the existing confirmation journal before exact-receipt cleanup; it
does not send a progress mutation. New/foreign records survive either decision.
Web and native use `useReadingProgressDecision` for double-tap exclusion,
cancellation, retired-account fencing and safe retry feedback, with authored
copy in all production locales. They show content without learning controls
while preparation or the post-decision live read is pending. A speculative live
response obtained before replay cannot activate the new writer after its ACK.

`replayReadingProgressGroup` sends only the selected safe canonical group, through
the same frozen single-receipt transport, after another complete scope comparison.
After its exact mapped ACK, `readingProgressConfirmation` writes a scoped durable
`content-progress-confirmed:v1` journal **before** deleting any matching member.
Cleanup validates the entire journal, holds only the short business-store lock,
and uses the platform's logical exact-receipt deletion (not raw localStorage
slots). It preserves newer aliases/stages. The journal is removed last, so a
restart can finish partial cleanup even after another view replaces and
acknowledges the winning pending slot. No extra HTTP is needed for confirmed
cleanup. Missing storage, corrupt/foreign journal members and interrupted cleanup
retain business records. These journals are not disposable cache entries; include
them in the Local-Only scoped-business-record recovery audit, without copying
remote credentials or an entire browser profile.

Web Reading/Study and its tracker must use `getWebReadingProgressStorage()`,
not raw localStorage. Pending operations share a short account/backend Web Lock;
do not hold it during HTTP. Lock acquisition is bounded to five seconds.
Persisting during pagehide cannot wait for this asynchronous lock: each write
first stages an immutable, uniquely named localStorage journal synchronously.
The locked operation selects the latest logical receipt, commits the original
pending slot, and removes only the captured old journals. Reads/key enumeration
merge slots and journals; callers must not infer the number of logical pending
records from the physical row count. A frozen basis wins over a duplicate journal
for the same write ID; malformed/foreign journals are retained for recovery.
Order within a runtime uses the receipt counter before comparing runtime heads,
so a wall-clock rollback cannot restore an earlier same-runtime write. This is
not cross-device causal ordering. Later stages created while a confirmation or
consolidation runs must survive; test both this case and reload/pagehide in a
real browser. Without Web Locks, retain journal data and support online saves,
but do not delete/conditionally replay using a pretend atomic comparison.
Mobile enumerates the existing business MMKV through
`mobileStorageAsync.readReadingProgressKeys`; it does not move that outbox into
the disposable SQLite cache.

The Web tracker requires an immutable account/backend binding. Do not restore
the removed guess-current-account path, delete progress after a generic 4xx,
or retry a receipt containing `replay_basis` with an unconditional PUT. Only the
conditional restoration owner may process that receipt. Before normal sends,
both writers recheck the current logical receipt, and mismatched acknowledgement
identities retain pending data rather than silently renaming a running tracker.
The Mobile bound `useReadingTracker` path follows the same rule: its ordinary
startup retry skips frozen receipts, rechecks the latest logical write before
sending, and validates both source type and source ID before ACK/event publication.
An explicit flush drains already queued immediate writes; superseded queued
intermediate writes are not sent. Every enabled `useReadingTracker` requires an
explicit immutable binding; a disabled cache-preview/review owner may provide
`undefined`, but cannot read a guessed account, save progress, or post activity.
Do not restore the legacy `useArticleReader`/alias-overlay loader or the
anonymous/current-registry fallback. Pure article types, normalization and safe
error descriptors live in `utils/articleReaderModel`; production entry reads go
through the scoped cache/preparation owner.

Counters use fixed domain/event dimensions only: disk hit, stale hit, miss,
revalidation, storage failure, eviction, obsolete result and elapsed wait. Do not
log resource keys, URLs, tokens, user text or raw errors. Tests exercise callbacks
and visible publication ordering, not source-string presence. Use deferred reads,
network responses and writes to prove account switching and invalidation safety.
See [Frontend And Mobile Testing](frontend-mobile-testing.md) and
[Application Performance Benchmarking](application-performance-benchmarking.md).
