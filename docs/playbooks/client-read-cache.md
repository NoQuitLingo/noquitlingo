---
name: Client Read Cache
description: Maintained ownership, identity, lifetime, storage, and invalidation rules for rebuildable client caches.
---

# Client Read Cache

Use this playbook when changing persistent read models, cover/page-image caches,
cache controls, or their Web, Desktop, and Mobile adapters. The durable design
rationale is in
[Client Read Cache Architecture](../plans/2026-09-07-client-read-cache-architecture.md).
Domain behavior remains in each domain's playbook.

Migrated durable catalog/user records follow [Local data](local-data.md), outside
this disposable store. Native retained-local admission is auth-owned and separate
from the cached session lease described below. Temporary and unmigrated resources
retain the existing limits; migration never globally ignores no-store or extends
validation timestamps.

## Ownership

`packages/shared/src/clientCache/` owns resource identity, bounded policy,
restore-before-refresh, request coalescing, conditional validation, generations,
and invalidation. Platform adapters provide atomic storage only.

The cache is a rebuildable read optimization. It is not:

- PostgreSQL or Desktop Local-Only business storage;
- a write-behind database or a queue for server mutations;
- an automatic persister for every React Query or HTTP GET;
- an explicit download, playback cache, highlight snapshot, or pending outbox;
- permission to display data after authentication or access is revoked.

Desktop has two separate SQLite concerns. The managed Python sidecar owns the
Local-Only business database. Electron owns the disposable client cache and
renderers access it only through the trusted preload contract. Remote Desktop
opens the Electron cache without starting Python. Mobile uses OP-SQLite and
private files; Web uses IndexedDB and Cache Storage.

Comic/PDF page bookmarks and pending conditional sync are business records owned
by `packages/shared/src/utils/pageProgress.ts`, outside this cache. Web/Desktop
use the separate `noquitlingo-page-progress` IndexedDB business database with
transactional CAS (also on HTTP origins without Web Locks); Mobile uses business
MMKV, including embedded PDF through a separate session-scoped bridge. Cache
clearing never deletes these records. Restoring eligible content may enable local
progress saves without HTTP confirmation; remote writes still require the exact
revision and an observed progress version. Reader retirement aborts its transport
immediately, then drains already-accepted local writes (including native CAS work
that outlived a UI deadline) before waking the store-bound runtime synchronizer.
That runtime re-reads pending records under current account admission; no reader
transport or cached authorization is transferred. This is an event-driven handoff,
not polling, and runtime controller disposal must not recursively wake itself.
A local save is not a server acknowledgment. See
[Local-first page progress](../plans/2026-09-13-local-first-page-progress.md).

Normal Mobile EPUB/plain-text Reading uses a separate durable bookmark and the
existing conditional Reading outbox; Web/Desktop reader integration remains
incomplete. Live learning-state readiness must
remain distinct from local progress readiness; Sentence Study and Review retain
their live gates. Reading `content_version` is anchor-bound: new navigation compares
`progress_version` after exact-document checks, then stages its own content token.
Frozen outbox receipts must still retain both original tokens unchanged.
Reading resume reconciliation is automatic: ordered intentional local navigation
may replay against its unchanged server basis; independent/unknown positions
fall back to a freshly read server position. Never order by device clocks or the
furthest sentence. Persist reconciliation before retiring captured pending writes;
late ACKs cannot delete newer navigation. Entry gives synchronization a bounded
opportunity, then resumes the retained device bookmark offline. Background sync
never moves an already opened viewport. Account/access and exact-document fences
remain mandatory; there is no position-choice UI. Home's server projection uses
`content_progress` when present, just like Reading; the cursor is a legacy fallback.
See
[Local-first Reading progress](../plans/2026-09-14-local-first-reading-progress.md).

## Scope, Identity, And Authentication

Create scopes with `createCacheScope`. A protected scope contains the normalized
backend deployment identity and authenticated account ID; Desktop Local-Only uses
its stable profile ID rather than a changing loopback port.

A resource key contains:

- domain and representation version;
- stable resource identity;
- every response-varying parameter, including locale, timezone, filter, size,
  document revision, and bounded page identity.

Never key or persist bearer tokens, refresh tokens, signed URLs, provider
messages, raw errors, local paths, or arbitrary response fields. Domain resource
builders must project and validate an explicit safe shape.

Authentication owns cache admission. First sign-in requires online verification.
A previously verified account/backend binding may restore protected display only
within its 24-hour authentication lease and while its token subject still matches.
Cache hits never renew that lease. Confirmed revocation or denial retires display;
a temporary transport failure does not become logout.

Capture the initiating runtime before asynchronous work. Account A to B to A is a
new runtime even when the final scope string matches. Late login, refresh, fetch,
file, and commit results from the old runtime must be rejected. Shared cache
owners expose an immutable admission snapshot (`scope` plus a monotonic epoch).
Read hooks subscribe to that snapshot, not only the scope string; the epoch belongs
to live ownership and must never enter persistent resource keys. Denial state is
owned by that admission/resource identity, not inherited by a new runtime.

## First-paint automation

- Browser: `pnpm --filter @noquitlingo/web test:e2e e2e/client-cache-first-paint.spec.ts e2e/client-cache-home.spec.ts e2e/client-cache-library.spec.ts --workers=1 --retries=0`.
- Electron + production Web + real main-process SQLite: `pnpm --filter @noquitlingo/desktop test:e2e:cache`.
- Android dev-client + real local backend + OP-SQLite: set `NOQUITLINGO_CACHE_E2E_DEVICE`, `NOQUITLINGO_CACHE_E2E_EMAIL`, and `NOQUITLINGO_CACHE_E2E_PASSWORD`, then run `pnpm --filter @noquitlingo/mobile test:e2e:cache`. Metro must already serve current code on 8081, with the device's port reverse configured. With multiple attached devices, set `NOQUITLINGO_CACHE_E2E_DEBUGGER_DEVICE` to the exact logical target returned by Argent. Use an English local test account with Continue history and Books; never production credentials.
- Native automation creates a test-owned loopback forwarding origin/profile, saves a non-token restoration record before switching, and restores the exact original account set in `finally`. It never clears app data or alters learning records. Artifacts default to `.local/cache-first-paint/`; keep them untracked.
- Release Android: build a non-debuggable APK from the candidate and save the exact installed dev-client APK first. Set `NOQUITLINGO_CACHE_E2E_RELEASE_APK` and `NOQUITLINGO_CACHE_E2E_RESTORE_APK` with natural mode. Dev tools provision verified auth, retire mounted owners and clear only the test-owned scope before installing with `adb install -r`. The journey then uses native UI only; no Metro/debugger dependency until teardown restores the original APK and account. Never uninstall or wipe app data to bypass signing incompatibility. Require a populated Books count and actual Home preview, not only a static collection header. When returning to the dev client, start its native launcher before the Metro URL to avoid Expo context-creation races. One recorded clean-relaunch recovery is allowed only during teardown; never rerun the measured release journey into a pass. Preserve failed/interrupted artifacts and verify the exact saved account set after manual recovery.
- Packaged Desktop: set `NOQUITLINGO_CACHE_E2E_EXECUTABLE` to a newly built candidate, not an old installed artifact. The natural journey kills the complete test-owned process tree and inspects SQLite read-only only after termination. Provision and gracefully close the authentication-only wait document before the first measured SPA visit, then assert the same saved account identity on restart. Do not seed another account/token on the second launch. Otherwise abrupt early exit can lose newly migrated Chromium auth storage and test a different scope despite intact SQLite rows. The fixture uses current externally served production Web assets; this does not qualify packaged asset delivery or the sidecar.
- Repeated qualification: `node scripts/testing/cache-natural-population.mjs android` (or `desktop`) requires the matching release artifact variables above. Default: one normal journey, one early exit, one stale restart. Prefer this small representative sample; use larger repetition only when it answers an unresolved statistical question. The predeclared schedule and SHA-256 identities are saved before running; a failure stops the batch and is not retried into a pass. `NOQUITLINGO_CACHE_E2E_RUNS` explicitly selects additional normal samples. `NOQUITLINGO_CACHE_QUALIFICATION_OUTPUT` selects an ignored artifact directory. `NOQUITLINGO_CACHE_E2E_AGE_MS` is physical stopped-process aging, not a fake clock.
- Set `NOQUITLINGO_CACHE_E2E_POPULATION=natural` to diagnose ordinary native population without preparation reads. This starts at admission of the new empty scoped account and enables bounded memory-only persistence attribution before admission. After Home → Books → Details, `NOQUITLINGO_CACHE_E2E_OPPORTUNITY_MS` declares the foreground window (default 5000; use 0 for the early-exit variant). Snapshot diagnostics once, force-stop, age while stopped, then restart with responses held. Never poll durable rows or issue additional cache-owner reads in this mode. Report the actual window including diagnostic/ADB overhead. This remains a development-client diagnostic, not release qualification.
- Distinguish cold metadata/action assertions from retained-disk fixture preparation. Optional cold persistence can miss its budget on busy development clients. The retained fixture uses real authenticated resource reads through the cache owner, confirms exact SQLite entities, and respects the existing repair cooldown before an actual process restart. No direct SQL seeding, lease extension, fake native clock, or mocked backend payloads. These are behavior gates, not release-device startup benchmarks.

## Read Lifecycle

`ClientReadCache.read` handles one explicitly declared `CacheResource`:

1. Give scoped disk restoration a short head start, then allow network work in
   parallel. The two-second storage deadline bounds waiting/admission, not entity
   eligibility. Already-started native reads retain their bounded executor slots
   until actual completion. If validation is still pending, a late snapshot may
   publish after rechecking age, identity, runtime, and withdrawal fences; it must
   never replace completed network data. Admit the next queued native operation
   before publishing the previous result so synchronous rendering cannot strand it.
2. Publish a fresh entry immediately and skip the network unless forced.
3. Publish a display-eligible stale entry through `onCached`, then validate it.
4. Send stored ETag/Last-Modified validators through the resource fetcher.
5. Treat `304` without a local entity as invalid and retry once unconditionally.
6. Validate a `200` projection before publishing or persisting it.
7. Publish validated, current-runtime data without awaiting optional persistence.
   Commit in a bounded background task only while the captured storage generation
   and initiating runtime remain current. Never use a persistence ACK as permission
   to keep a loaded screen visible. Successful flight settlement is not cancellation:
   do not abort a queued storage snapshot still needed to supply the commit's
   generation. Real cancellation and subsequent clears/account retirement still
   fence that write independently. The deadline executor exposes separate bounded
   caller waiting and actual `completion`. Persistence consumes completion of the
   **original** generation read; never reacquire an arbitrary post-response generation.
   A commit's wait timeout is not corruption: retain its bounded write slot until
   actual completion, and classify native rejection/cleanup before considering repair.
   Queue admission deadlines, concurrency/payload caps, explicit-clear fences and UI
   wait budgets remain unchanged. Queued work rejected before execution stays rejected.

Background warming uses `ClientReadCache.prefetch(resource, { signal })`, with
one serial scheduler per feature. It yields to existing foreground reads and
writes, then awaits the actual completion of its own persistence attempt, even
past a UI storage timeout. Resolving is not proof of a successful write; storage
remains optional. Callers cancel when route/app focus, connectivity, or ownership
changes. The cache also fences waiting prefetches on scope change/invalidation;
cancelling one consumer does not cancel another foreground consumer of the same
flight. Normal `read` calls never acquire a persistence wait.

A JSON `cacheOnly` read restores an eligible disk snapshot without fetching or
revalidating, even when stale. A miss/expiry reports `unavailable` without
withdrawing other owners. It uses a separate flight from ordinary reads so a
hidden restoration cannot suppress foreground validation or join its network
wait. Storage deadlines, scope/admission, generations, pagination and original
validation timestamps still apply; a cache-only read never renews freshness.

Temporary network failure may return eligible cached data with
`refreshFailed=true`. Retained disk data older than its restoration/display deadline
may supply a validator but cannot initialize a new view without validation.
React Query freshness also uses that entity's validation timestamp, not the time
`onCached` or an offline fallback was published. Unmounting during validation and
returning must revalidate a stale Query snapshot rather than grant it a new fresh
window; mounted content remains visible throughout.
Already admitted, mounted same-identity snapshots remain visible during ordinary
refresh failures and after cache age expires; no cache timer fabricates an error
or truncates a loaded list. Detached snapshots must pass restoration eligibility
again. None of this changes validation timestamps, retention, authentication
leases, or authoritative withdrawal. Normal Reader entry waits for its selected
durable bookmark, not a temporary cache-preview reader.

Restart/restoration E2E tests must observe the exact expected persisted rows before
reloading or advancing a fake clock. Visible UI is not a persistence ACK; a large
`page.clock.fastForward` can fire the optional storage deadline while a write is
still pending. For paginated fixtures, await the durable head before requesting a
persisted tail, and the expected updated rows before testing a later restart. Do
not add arbitrary sleeps or make production publication await cache writes.

`401`, `403`, `404`, `410`, and confirmed document revision replacement are
terminal withdrawals for the affected projection. Cancel matching work, clear
visible owners, advance the durable generation, and require an explicit retry.
Do not turn a denial into a focus/reconnect retry loop. A domain-scoped JSON
`404`/`410` is not account-wide image revocation: a missing chapter must not
withdraw unrelated book, audiobook or comic covers. Image endpoint denials still
retire their matching media keys; authentication/access denial and explicit
account-wide clears retain their existing image-withdrawal semantics.

At most 64 logical flights and four network fetches run in one cache owner. Equal
scope/key reads share work. One consumer abort does not cancel remaining
consumers; the last consumer retires its flight immediately. A network-fetch
slot is released only when the underlying resource promise actually settles,
including delayed cancellation and missing-entity repair. Retiring a scope does
not reset physical fetch accounting. Chapter delivery also drains the owned
request/body/digest completion after its deadline wins the caller wait.

## Screen Publication

Admitted metadata is usable independently of artwork. Books titles and safe
metadata/detail actions must not wait for a cover cohort, decoding, or native
image display. Keep loading placeholders and reduced-motion fades inside cover
geometry; only genuinely pending JSON needs whole-card skeletons. Preserve keyed
image readiness and late-callback fences when virtualized cells are reused.

Home's two sections use `useNavigationReadModel` and the existing platform
QueryClient. Neither waits for the other or a second persistence-scope registry.
Runtime progress/mutation invalidation refreshes these mounted owners; focus
revalidates without explicitly retrying denials. Continue preparation and its Home
consumer must use the same `includeDeviceLocal` variant so background refreshes
update the snapshot actually displayed. Upload completion refreshes only
the summary section (one complete preview entity), not Continue. Do not patch
independently aged collection fragments into screen-owned copies. Desktop's local
audiobook catalog and full remote mirror projection enrich the displayed summary
without blocking it or persisting the merged device view; Query keys include the
captured admission epoch and terminal remote withdrawal suppresses enrichment.

Retained-screen visibility and data observation are separate ownership decisions.
Publish image inactivity before freezing a hidden subtree so its image leases and
queued work can retire, while preserving admitted data and scroll state. Use actual
visibility, including a visible player-return surface, rather than focus alone.
Deferring a hidden view's automatic synchronization must preserve local committed-data
observation, explicit refresh and the existing preparation coordinator.

An explicitly selected Books page restores alongside directory/state reads.
Matching page metadata can render before the directory, but collection controls
remain pending until the directory is known. Never silently substitute a different
source or reset a selected collection because its directory has not arrived.

## Optional Chapter Transport

`clientCache/chapterDelivery.ts` is a per-flight transport helper below the existing
`readingCoreResource`, not a second content cache. Web and Mobile Reading and
Sentence Study supply `ChapterDeliveryTransport`; no provider picker, token or
capability becomes resource/Query identity. Plain Text and conditional reads keep
the ordinary backend path. An unconditional EPUB read may opt in with
`X-NoQuitLingo-Accept-Delivery: v1`; ordinary JSON (including large units) remains valid.

Strict chapter descriptors pin canonical/requested IDs, variant, revision and
binding. Only the relative, field-validated server route goes through authenticated
navigation transport. The external edge GET receives only its capability and JSON
Accept header, with cookies/referrer/session headers omitted and redirects refused.
Web uses plain Fetch and available WebCrypto. Mobile uses Expo streaming fetch for
both protected negotiation and external reads, and native binary SHA-256; standard
RN Fetch cannot provide the required bounded reader. A Web runtime without a digest
implementation simply retains the ordinary server path. Runtime/binding fences
cover asynchronous imports, requests and hashing, including A→B→A retirement.

Control/error envelopes are bounded to 64 KiB; actual edge core bytes to 4 MiB,
independently of Content-Length. Completed-body SHA must match its core ETag and
projected IDs/revision must match the descriptor. These bounds do not cap the
independent ordinary/large server JSON path. Approved key/revision/ETag-bound
content responses can persist without age expiry. Private/no-store responses
remain transient; personal state remains separate.

One 15-second operation owns negotiation, one pinned renewal, one permitted server
fallback and any missing-entity repair. Only finite transport/capacity/profile
failures permit fallback; permission/revision/integrity/unknown failures do not.
Neither renewal nor fallback can replay the one-shot foreground navigation hint.
Cancellation retires the consumer promptly but retains physical fetch capacity
through late headers, reader cancellation and digest completion. Tests of these
adapters do not establish native cookie/redirect behavior or live cloud delivery.

## JSON Policies

The source of truth is `packages/shared/src/clientCache/policies.ts`. Times start
at successful validation, not last access.

| Domain               |  Fresh | Display |  Retain | Entries |  Bytes | Single entry |
| -------------------- | -----: | ------: | ------: | ------: | -----: | -----------: |
| `navigation`         |  1 min |   1 day |  7 days |      80 |  8 MiB |        1 MiB |
| `podcast-catalog`    |  5 min |   1 day |  7 days |     120 | 12 MiB |        1 MiB |
| `player-core`        | 1 hour |  7 days | 30 days |      40 | 48 MiB |        4 MiB |
| `reading-core`       | 1 hour |  7 days | 30 days |     256 | 64 MiB |        4 MiB |
| `dictionary`         |  1 day |  7 days | 30 days |     300 | 16 MiB |      512 KiB |
| `statistics`         |  1 min |   1 day |  7 days |      80 |  8 MiB |        1 MiB |
| `visual-content`     | 1 hour |  7 days | 30 days |     120 | 32 MiB |        2 MiB |
| `ocr-result`         |  5 min |  7 days | 30 days |     120 | 24 MiB |        1 MiB |
| `review-preview`     |  5 sec |  15 min |   1 day |      20 |  2 MiB |      256 KiB |
| `user-state-preview` |  5 sec |  15 min |   1 day |      80 |  4 MiB |      512 KiB |

Home Continue (`user-state-preview` / `navigation-continue-v1`) is a display-only
resume shortcut, not live progress authority. Its display lifetime spans its full
existing one-day retention, rather than the domain's fifteen-minute default;
five-second freshness and all other user-state/review preview limits stay unchanged.
`getCacheDisplayMs` owns this exception for both disk reads and new Query observers.
Keep the existing resource keys, schemas, quotas and invalidation domain so an
upgrade can restore previously saved Continue entries without an online refill.
An offline hit never renews validation or the independent authentication lease;
account changes, denial and authoritative clears still withdraw the projection.

Mobile Podcast Search Trending and categories likewise restore throughout their
existing seven-day retention window. Their five-minute freshness, authentication
requirements, and the one-day display limit for other `podcast-catalog` resources
are unchanged.

Reading preparation retains both Reading and Study variants for the active
chapter and up to twenty recent roots, with up to three directory neighbors per
root. That bounded neighborhood can require 168 entries. Its entry allowance
also leaves room for Review and on-demand chapters; the 64 MiB domain, 4 MiB
per-entry and global byte limits still apply. A preparation working set beyond a
byte limit can still be evicted; checkpoints do not pin content.

The device-wide JSON limit across all saved scopes is 1,200 entries and 192 MiB.
Per-domain limits are also shared across scopes, so saved accounts cannot multiply
capacity. Unknown storage usage must not be reported as zero.

## Bounded Pagination

Persist at most the first three pages of an eligible query family. Page index is
zero-based; filters and other response parameters identify the family, while the
offset identifies the page.

The first page owns a monotonic family revision, reserved during its short storage
read so network publication need not await a cache write. Later persisted pages
carry that revision. A changed head or middle page atomically retires the obsolete tail, and
late writes with an older revision are rejected. Page three and later, or a tail
without a validated head, are online-only. UI owners must truncate their in-memory
tail when the revision changes.

Use `useClientReadInfiniteQuery` for the shared sequential-refresh behavior.
Repeated end-of-list events join the active request; denial remains hidden until
explicit retry.

## Media Cache

Lists and cards prefer structured thumbnails (`artwork.thumbnail_url`,
`cover.thumbnail_url`, or flat `thumbnail_url`) over original-size media URLs.
Do not embed `data:image` payloads in catalogs or saved resource identities.
The bounded, display-only encoded fallback described below is not a catalog
payload or permission to persist inline image data.

Only rebuildable raster media belongs here. Images use a SHA-256 key derived from
a credential-free descriptor, an opaque platform-owned filename, a validated MIME
type, and atomic file publication. Never persist inline base64, arbitrary URLs, or
caller-selected paths.

| Store             | Entries |   Total | Single file | Requests | Fresh / display / retain |
| ----------------- | ------: | ------: | ----------: | -------: | ------------------------ |
| Covers/thumbnails |  No cap |  No cap |       8 MiB |        4 | 1 / 7 / 30 days          |
| Page images       |     128 | 256 MiB |      16 MiB |        2 | 1 / 7 / 30 days          |

Web, Desktop and Mobile do not evict covers by count or total bytes. The
per-file bound, temporary expiry, account clear, authorization and repair rules
still apply. Browser or device storage can still be reclaimed. Keep disk retention
separate from the bounded warm leases and [background preparation](local-data.md#preparation-and-observation).

A media `cacheOnly` read restores eligible local bytes without fetching or
revalidating, and returns a null file on miss/expiry. It shares the existing scope,
quota, file leases, storage deadlines and invalidation owner. Its flight is separate
from a normal read so it cannot suppress a real download or join its network wait;
a matching denial or clear cancels both modes. Cache-only reads never renew age or
authentication admission. Consumers must still retire displayed leases on denial.
`useMediaReadModel` also accepts this mode for mounted neighboring cards: a miss
or storage failure stays idle without a native remote fallback or a failed-URL
notification. An unavailable hidden file gets one idle disk-only retry so cold
native queue contention does not strand it until selection; retirement cancels
the retry, and a second miss never starts polling. Changing to an ordinary read validates stale bytes while preserving
an already-held file lease and source; read mode is not media identity.

A media write's UI deadline does not prove that native publication failed. Keep
its original completion owner: temporarily quarantine uncertain writes, then
resume disk reads when all overlapping writes are known to have settled
successfully. Never release another failed write/clear's quarantine; actual
rejections and timed-out authoritative withdrawals still fail closed. Waiting
readers retain the same bounded deadline, generations, and admission fences.
Do not clear healthy media files merely to recover a late successful commit.

Single-key media invalidation advances a durable resource fence, including when
that key is absent, without changing unrelated resources' write generations.
Whole-scope invalidation advances the account fence and must preserve other
accounts. Both fences use the account's monotonic invalidation sequence, so a
read/commit still carries one numeric generation: the later of its account and
resource fences. Never rebase downloaded bytes onto a newer generation. SQLite
and IndexedDB retain fences across reopen; schema changes rebuild the owned,
disposable media cache and fence pending writers.
Browser single-key invalidation deletes the scoped compound key directly without
enumerating the media index; whole-scope invalidation keeps its separate scan.

File and index publication must be atomic. Repair removes orphaned index rows,
orphaned files, and abandoned temporary files without crossing the owned root.
If an indexed file is missing or reclaimed by the OS, refetch it; a `304` without
bytes must be retried unconditionally.

Cover view models may reuse a bounded in-process warm lease set (64 images,
16 MiB, at most five minutes and never beyond the original display deadline).
Use credential-free descriptors for synchronous lookup before asynchronous hashing
or storage restoration. Each mounted view retains its own file lease; eviction
must not revoke another visible consumer. Scope transitions, hard invalidation,
denial, revision replacement, and decode failure retire matching warm leases.
Fresh warm hits skip storage; stale hits remain visible during ordinary validation.
Web reveals already-decoded images before paint, while lazy admission still bounds
cold requests. Viewport admission is not media identity: enabling a lazy warm
cover must not release its mounted lease, clear its URI, or restart decoding.
Warm-tier eviction must not hide a mounted cover during a later shelf-page render.
Mobile entry preparation may own one in-progress, disk-only restoration per media
cache, bounded to two seconds including hashing. Leaving Home stops admission of
further items, but lets that current restoration finish. A matching foreground
descriptor can await it and acquire the completed warm lease before starting its
own hashing/read; a miss resumes the ordinary path. Forced validation does not
wait for preparation. Scope retirement or an owned invalidation cancels the
restoration; before its resource key is known, key invalidation conservatively
retires it too. This handoff does not merge cache-only and network flights, retain
a hidden view lease, change freshness, or start network work in the background.
Shared file media publication compares validated response bytes with the existing
file for that exact scope/key. Every file adapter must provide a bounded content
matcher. An unchanged `200` renews metadata but retains the opaque file ID; a
changed image, missing/corrupt file, different account/key, or obsolete generation
must not reuse it. Web also retains one Blob URI per file while any lease is held:
opening that file during `304`/unchanged `200` validation cannot restart decoding,
and releasing one consumer cannot revoke another. Mobile comparisons read/yield
in bounded chunks for both cover and page-image roots. Do not derive public file
IDs from content hashes or relax cache lifetime, generation, and protocol
authorization rules to hide flicker.
Regression tests must observe intermediate `src`/opacity mutations and cover
`onCached -> validated file`, not only warm hits or the final visible image.
Do not prefetch the whole library or extend authentication leases.

Mobile and Web/Desktop cover transport may hand already-validated response bytes
to a bounded, view-owned transient display lease when `no-store` forbids saving or optional
persistence fails. This is not a reusable cache entry: never persist its URI or
bytes, retain it in the warm tier, or enable native image caching for it. Release
its byte budget with the last consumer and fence it with the same admission,
denial, and cancellation rules as a disk lease. The ordinary cover path still
uses structured thumbnails and opaque files; memory-only encoded display sources
are an internal fallback, never catalog payloads or saved resource identity.
Web/Desktop uses revocable Blob URLs; Mobile uses display-only encoded sources.
Both bound active leases to 64 images / 16 MiB, including conversion overhead.
Podcast rows must not race an eager native URL request against this owner.

### Negotiated managed book covers

Canonical `/api/content/delivery/cover/{item}/{cover-thumb|cover-large}` resources
opt into delivery on their ordinary authenticated image GET. Disabled/ineligible
server delivery remains one request; other covers and page images keep their
existing transport. A private versioned resolution can select a capability hop
or an independently authenticated server route. Only the backend receives session
credentials. Edge reads omit cookies and carry the requested flight capability
in a header, never a URL or cache key. Redirects and malformed descriptors fail
closed.

One `ImageReadSession` belongs to the coalesced media flight, including its
missing-byte 304 repair. It retains the first resolved revision/validator, one
renewal and one permitted server fallback under a single deadline. A revision-bound
renewal may return the image directly after delivery is disabled; it must keep the
original validator. After server fallback or direct-image renewal, a missing-byte
304 repair stays on that exact server route rather than probing the edge again.
Managed images require a strong digest ETag and the prepared WebP byte bound.
On Desktop, the custom protocol supplies `image/webp` only when an upstream
managed-cover `304` omitted `Content-Type`; otherwise Electron invents
`text/plain`. Never overwrite explicit MIME types or relax renderer validation.
Approved v3 direct/negotiated bytes and 304 carry `private, max-age=0` plus the
validated local-retention key/revision binding. Unapproved legacy no-store bytes
remain transient. Capabilities and descriptors remain ephemeral. Authoritative
denial and rejected new bytes cannot produce raw/native fallback URLs. Ordinary
network/5xx failures preserve an independently verified usable local entry.
The terminal owner clears matching visible/warm leases, blocks automatic
focus/decode retries, and allows an explicit retry. Platform adapters fence both
header receipt and completed bytes against the original API runtime, including
A to B to A. Valid private/no-store bytes use existing bounded transient leases;
failed optional display allocation is not permission to bypass delivery. Mobile
keeps managed covers out of the native image cache and does not signal a parent's
alternate provider fallback on terminal failure. These client tests do not qualify
cloud cache collapse, native networking or Electron runtime behavior.

Web/Desktop Books can recover a confirmed cover revision conflict by refreshing
only the affected bounded shelf metadata page. Coalesce failed covers on that
page, update only saved cover fields, and let changed URLs start new image reads.
Spend at most one recovery attempt for both the old URLs and their replacements;
unchanged URLs, failed metadata refreshes and a second conflict stay terminal until
explicit retry. Keep account/selection fences, pagination checkpoints and library
membership intact. Never turn arbitrary 409s into catalog refreshes, strip revision
pins, clear the whole library, or retry the old image transport automatically.

Explicit audio downloads, full documents, playback caches, and local source files
are separate stores. Cache settings and cleanup must preserve them.
[PDF offline resume](pdf-runtime.md#automatic-pdf-page-cache) uses disposable
full-page images, not a downloaded document. Clearing the cache may remove
offline pages but never the separately owned bookmark.

An explicit-download owner binding can admit only its matching retained media,
allowlisted metadata, transcript snapshot, progress outbox, and learning outbox
after the authentication display lease expires. That is not a stale
`ClientReadCache` hit, does not renew the lease, and does not authorize a server
request. The ordinary audiobook catalog remains cache/auth governed; its
**On this device** projection may instead be synthesized from verified download
manifests. Explicit logout/account switching revokes this media admission even
though file deletion remains a separate user action. See
[Audiobook System](audiobook-system.md).

## Storage Adapters

| Platform | JSON/index           | Files                                         | Cross-owner notification                                               |
| -------- | -------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| Web/PWA  | IndexedDB            | Cache Storage                                 | BroadcastChannel after durable invalidation; Web Locks for publication |
| Desktop  | Electron-main SQLite | Private `userData` roots and opaque protocols | Trusted IPC after durable invalidation                                 |
| Mobile   | OP-SQLite            | Private app files                             | Native owner subscription                                              |

Storage operations are short and atomic. Do not perform network, large-file,
provider, or CPU work inside a database transaction. Generations survive clearing
an empty scope so delayed writers remain fenced. SQLite eviction and refresh
maintenance batch row mutations with bounded parameters (400 scope/key pairs,
800 bindings per statement), rather than awaiting a native call for every row.
Keep exact composite identities, generation updates and all chunks in the same
transaction. Refresh still validates retention metadata in JavaScript before
separating deletion from revalidation marking; it never reads chapter payloads
or extends their lifetime. Do not compensate for long maintenance with larger
read deadlines or overlapping transactions.

Mobile starts JSON and cover storage preparation when its cache runtime is first
created, alongside authentication/bootstrap. Native module loading, schema checks
and media repair should begin before the first screen's restoration deadline.
Preparation does not block account admission or UI and tolerates unavailable
native modules; ordinary reads keep the bounded retry. Page-image storage stays
lazy until a visual reader needs it.

Mobile's `mobileSqliteDriver.ts` owns one OP-SQLite connection and bounded executor
per native database path across Fast Refresh. Cache owners borrow leases; failure
of one initializer cannot close a connection still held by another owner. Releasing
the last lease waits for actual completion of queued/admitted work before closing,
and retired leases cannot start more SQL. The private diagnostic memory connection
uses the same driver without entering the persistent connection registry.

Use asynchronous `execute` for statements and explicit BEGIN/COMMIT/ROLLBACK;
do not use OP's synchronous query/transaction helpers or HostObject result rows.
Queued work can expire or be cancelled before BEGIN. Once native work starts, its
executor slot and completion promise remain owned until COMMIT/ROLLBACK settles;
a UI timeout is not permission to close or start overlapping work. File publication
and network work remain outside SQL transactions. Optional caller cancellation is
not serialized across Electron/PDF IPC; those transports retain their own admission
and durable-generation fences.

Local snapshot synchronization retries a queue admission timeout on the restriction
read or commit, with at most two retries in the same account scope. A busy commit
reuses the received snapshot. Mounted resources whose automatic synchronization
was deferred resume when the runtime becomes available again.

Mobile reusable content uses private `documentDirectory/client-content/` with the
existing three directory names, filenames and application IDs. The old OS-cache
rows remain disposable and are not synthetically revalidated. Convert only this
trusted Expo `file://` URI to OP's native absolute directory. Business records
remain in their separate `client-data/` root.
Adding/changing this native binding requires a rebuilt client, not a JS-only OTA.
An older shell without OP-SQLite can still fall back to online reads through the
existing lazy-storage failure path; it cannot gain offline SQLite support via OTA.

The three Mobile content databases use FULL synchronization. WAL is enabled only
with SQLite 3.51.3 or newer, or fixed maintenance versions 3.50.7/3.44.6. Older or
unrecognized versions use DELETE/FULL. Let SQLite checkpoint and convert an existing owned WAL database;
never delete live `-wal` or `-shm` files manually.

Desktop renderer/main timestamps may differ slightly. IPC accepts at most five
seconds of positive skew, clamps validation to main-process time, and preserves
the original lifetime. Do not weaken future-timestamp validation in the indexes.

### Atomic Media Reads And Cancellation

A media-index fast path must return the entry (or proven absence) and its effective
scope/resource generation from the same database snapshot. The SQLite healthy-hit
path uses `UPDATE … RETURNING` to touch recency without explicit BEGIN/COMMIT trips;
validate the original access timestamp and returned entry rather than repairing malformed
fields into an apparent hit. An existing-scope miss proves absence and reads its
fence together. Invalid candidates or a missing scope require fresh transactional
validation/repair; reuse no earlier fence.

Standalone statements and transactions must share the driver's serialization
owner, including on Desktop. Transaction callbacks use the private connection,
not a public queued method that would wait on itself. Verify rollback isolation
with real SQLite; a faster mock or fewer statements does not prove this contract.

Check cancellation inside the serialized file/index queue before index access,
between index and file access, and after an uncancellable file open. Release a
late file lease and reject the obsolete result; keep physical queue ownership
until the admitted work settles. A check only in the caller's queue leaves obsolete
reads able to delay current visible demand. See the implementation in
`clientCache/media/{sqliteMediaIndex,fileMediaStorage}.ts` and the focused
concurrency checks in `mediaReadCacheConcurrency.test.ts`.

## Mutation And Invalidation

Call the shared mutation invalidation map only after the authoritative mutation
succeeds. Invalidate the narrowest domains that can have changed. Ordinary playback
progress affects statistics and user-state previews, not Review queues, immutable
content, or images.

Use `cache.refresh` / `refreshScope` for non-destructive read-model changes. These
advance the same durable JSON generations and retire detached snapshots, but mark
notifications with `mode: "refresh"`. Mounted owners keep admitted same-identity
data while revalidating; neither validation timestamps nor authentication leases move.
For domain refresh without a denial, retain revision-bound JSON and atomically mark
it `needsRevalidation` while advancing the generation. The marker survives storage
reopen and crosses Desktop/PDF cache bridges. Cache-only restoration may display it;
an ordinary read publishes it as stale and sends its existing validators even inside
the normal fresh window. Transient failure preserves both bytes and marker. Only a
successful current-generation validation commit clears the marker. Temporary rows,
explicit clears, repairs and denials retain their removal semantics. SQLite adds
the marker column in place; do not bump the destructive cache schema version merely
to introduce this optional field.
Infinite reads refresh the already loaded depth sequentially. A changed page
membership retires the obsolete tail; a domain may declare a pagination identity
so a progress-only update does not masquerade as a reordered episode list. Old
in-flight work remains fenced, and old tail revisions are never used for new
persistent writes.

Use `invalidate` / `invalidateScope` for explicit cache clearing, content removal,
possible source replacement, and terminal withdrawal. These still remove visible
content immediately. Failed explicit-clear recovery still escalates to a hard
whole-scope clear. A failed optional commit or mutation refresh is different:
first distinguish actual failure from a caller merely exceeding its wait budget.
A still-running commit retains ownership; a confirmed never-started operation
cannot corrupt the database and does not trigger repair. For actual uncertainty,
quarantine optional restoration/writes, then use bounded, silent storage repair.
`mode: "repair"` is a physical JSON-generation fence only; it cannot withdraw
mounted snapshots, restart network reads, or clear mounted image owners. Repair
cannot discharge a failed explicit clear or access denial by silently changing
its meaning. Refresh and repair intent cross Web BroadcastChannel, Desktop IPC,
and Mobile notifications; missing or invalid intent must never weaken a clear
or denial.

Ordinary catalog metadata, favorite/playlist changes, subscriptions, and subtitle
publication refresh JSON without clearing raster stores. New versioned descriptors
and the media validation lifetime refresh images independently. Applying AI
collection grouping changes navigation/classification metadata only; it does not
replace books or clear raster/reading-core stores. Mutation intent is explicit,
not inferred merely from a domain list containing `reading-core`. Destructive
content/revision invalidation and explicit settings cleanup retain media cleanup.

Whole-scope removal is required for logout, account removal, confirmed
unauthorized access, or recovery after a failed clear. Removing an inactive saved
account must target that account directly without switching the active runtime.

A clear operation blocks disk restoration while it runs. If it times out or
fails, keep that scope blocked and perform a successful whole-scope cleanup before
trusting storage again. Peer notifications occur only after durable invalidation
and are never echoed back.

## Domain Boundaries

Normal Mobile and Web/Desktop Reading do not warm chapter cores on open or on a
settle timer. An actual next-unit action may attach one ephemeral navigation intent
to the existing foreground `reading-core` demand (`includeSentences: false`). The
intent names the previous canonical unit/revision and exact known next target;
it is advisory, not authorization, persistent DTO data or a cache/Query identity.
First opens, resumes, backward/jump navigation, review, refresh and retry stay exact.
Fresh client/Query hits and joined reads retire unused intent; it can annotate at
most one HTTP attempt, never a later validation or a recursive prefetch chain.
Account-admission changes (including A→B→A), focus loss, cancellation and owner
retirement cannot revive it or cancel another consumer's shared demand.

The server independently admits the predecessor and bounded following units in the
same publication before proposing a compressed range on a foreground cache miss.
Cache hits never force a new batch; capacity pressure drops optional expansion.
The Mobile reading-layout owner hands off one in-memory intent across chapter route
replacement; Web binds it directly to the imperative load. Image-page Reading
keeps its separate adjacent-section owner. Do not instantiate another reader,
preload learning/progress state or download chapter assets to warm text. Progress
reconciliation remains an entry-time operation rather than a cache hit.

Keep cross-cutting lifecycle here and resource-specific semantics with their
owners:

- source library and Reading/EPUB: [Content Source Library](content-source-subscriptions-v1.md)
  and [Content Protocol And EPUB](content-protocol-epub.md);
- Podcast and Audiobook: [Podcast Runtime](podcast-system-runtime.md) and
  [Audiobook System](audiobook-system.md);
- Comic, PDF, and OCR: [Comic Protocol](comic-content-protocol.md),
  [PDF Runtime](pdf-runtime.md), and [Content OCR](content-ocr-runtime.md);
- dictionary: [Dictionary Runtime](dictionary-runtime.md);
- authentication and transport: [API Client](api-client.md).

Only completed OCR results with an exact document/result revision are
persistable. Running, queued, failed, and cancelled jobs remain live state. A
network failure may display an eligible old completion but must not mark a tracked
job complete. Replacement, deletion, or terminal denial retires both result and
page-image owners.

## Settings, Diagnostics, And Privacy

`createClientCacheControls` reports usage and clears one captured account/domain
lease. Settings display the current account's combined disposable cache usage,
not a device limit or an all-account disk footprint. The single
Clear action retires all three owned caches for that account, including covers
and page images. An A to B to A transition cancels a prepared clear. JSON-domain
clearing also retires associated temporary raster owners, while preserving
downloads, outboxes, playback state, and the Local-Only business database.

Diagnostics are bounded per-domain event counters and read durations. A read
duration may include background validation and is not a first-paint benchmark.
`enablePersistenceTrace()` additionally enables fixed-family counters and a
256-event memory-only ring, read through `persistenceSnapshot()`. Disabling it
clears the trace. It does not read storage, trigger repair, log statements or
persist telemetry. Runtime-local operation numbers correlate restoration,
persistence candidates and commit outcomes. Count candidates before generation
or capacity rejection, not merely calls that reach the adapter. Record late
completion/failure separately from a caller deadline; `stored` can arrive after
a repair already removed the record, so it is not proof of current retention.
Clear/repair events describe cleanup, not authoritative display admission.
The `json-storage` family has a separate native-executor operation sequence;
its admission/completion phases distinguish inner queue rejection from an outer
caller deadline. Elapsed values are observed JS operation latency, not native SQL
execution time. Capture the diagnostic window explicitly: callbacks from work
already running when tracing was enabled can appear without their starting event.
Never log payloads, cache keys, URLs, account IDs, tokens, user text, local paths,
or raw exception messages.

Natural-population acceptance must use a predeclared foreground opportunity and
real process restart without preparation reads, manual repair, or waiting until
all rows appear. Keep prepared-cache restoration as a separate test. Repeat the
natural journey on release Android and packaged Desktop before making reliability
or startup-performance claims; report missing projections rather than removing
them from the denominator. Preserve authentication/business data during setup.

## Verification

Choose change-scoped coverage using
[Post-Change Verification](post-change-verification.md). Widen to package or
cross-client gates for shared impact or uncertain coverage; the commands below are
available gates, not a mandatory sequence for every edit:

```bash
pnpm --filter @noquitlingo/shared test
pnpm --filter @noquitlingo/web test
pnpm --filter @noquitlingo/mobile test
pnpm test:desktop:smoke
pnpm test:desktop:e2e
```

For backend resource/revision changes, also run the backend gate from
[Backend Testing](backend-testing.md). SQLite adapter changes require real SQLite
tests, reopen/integrity checks, corruption/clear recovery, and the relevant native
or packaged artifact. Browser unit tests are not evidence for Electron-main or
OP-SQLite behavior.

Scope performance claims to the measured cold, warm, restart, stale-refresh or
temporary-outage profiles with a user-visible readiness signal; broader claims
need matching coverage. Follow
[Application Performance Benchmarking](application-performance-benchmarking.md).
Keep case reports in Git-ignored `docs/reports/` and raw evidence in the authorized
local artifact location, separate from reusable self-evolution notes.
