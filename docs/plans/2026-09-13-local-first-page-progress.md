# Local-first Comic and PDF progress

## Approved product outcome

Remember the reader's place across temporary outages and app restarts. Opening,
turning pages, closing, and returning should not expose cache or sync machinery.
Whole-book offline downloads are out of scope. Existing content availability and
authentication admission rules remain unchanged.

## Visible behavior

- Restore this account's same-document bookmark without waiting for HTTP.
- Persist genuine navigation locally before remote synchronization. Initial
  rendering and restoration are not new reading actions.
- Normal loading, offline saving, successful sync, and transient sync failures
  remain quiet. A late response never moves an active reader.
- Local persistence failure is actionable and must never claim a successful save.
- Independently changed positions remain preserved. Offer a non-blocking position
  choice; do not silently use highest-page or device-wall-clock ordering.
- A replaced document retains its old bookmark under the old exact revision.
- Clearing disposable content caches does not clear bookmarks or pending work.

## Ownership

The existing read cache owns disposable manifests and images only. A shared page
progress module owns durable bookmarks and pending writes, conditional sync,
account/runtime fences, and recovery decisions. Web/Desktop and native adapters
provide durable storage. Native-hosted PDF must use a session-scoped business
storage bridge, not WebView localStorage/IndexedDB or the disposable cache bridge.
Web/Desktop use the separate `lumoralingo-page-progress` IndexedDB business
owner with transactional compare-and-set and strict durability. This does not
require Web Locks/HTTPS. Mobile uses business MMKV. None is owned by cache clear.

A record identifies backend/account, source type/ID, exact document revision,
current page, sticky completion, last observed server progress version and an
exact local change ID. Successful synchronization retains the bookmark and clears
only the acknowledged pending change. Writes and ACKs must not erase newer work.

The backend compares an opaque progress version under the same document lock as
ordinary page writes. File identity is not a progress concurrency token. Equal
already-applied effects can be acknowledged without rewriting timestamps. A local
change with no observed base must first reconcile with live state; fetching a new
base cannot authorize overwriting a different remote position automatically.

## Acceptance matrix

- Online read -> disconnect -> navigate -> restart -> offline resume -> reconnect.
- Restart after successful synchronization still restores a local bookmark.
- Local storage fails: retain current page, report save failure, retry storage.
- Delayed sync ACK cannot erase a newer page; unknown-outcome retry is safe.
- Concurrent remote reading: preserve both, resolve explicitly without a late jump.
- Backward navigation remains valid; completion survives coalesced backward moves.
- Cache clearing, route changes, account A/B/A, and document replacement preserve
  the correct business records and never send using a different runtime.
- Missing page bytes report content unavailability, not progress loss.

## User flow

```mermaid
flowchart TD
  Open[Open an available comic or PDF] --> Resume[Resume this device's saved place]
  Resume --> Read[Read normally]
  Read --> Save[Save each page change on this device]
  Save -->|Saved| Quiet[Keep reading without a banner]
  Save -->|Local storage failed| Retry[One save warning with Try again]
  Quiet -->|Connection available| Sync[Sync in the background]
  Sync -->|No competing change| Quiet
  Sync -->|Another position also changed| Keep[Keep the current page and preserve both positions]
  Keep -->|Next entry| Choose[Choose where to continue]
  Choose --> Read
```

## Verification boundaries

Exercise the acceptance matrix through the actual platform storage owner.
Browser-hosted bridge tests do not qualify shipped MMKV/WebView behavior, and
SQLite request races do not qualify PostgreSQL concurrency. Keep those checks
separate from the standard package gates and from unrelated Reading workflows.

## Rollout

Deploy the backend protocol before distributing independently updated clients.
There is intentionally no unsafe unconditional-write fallback for older servers.
Keep the existing offline authentication lease and content-availability boundaries;
this change does not make missing page bytes available or grant offline access
indefinitely.

## Follow-up: explicit offline downloads

Design complete-book download/removal and offline-access policy separately. Only
complete, verified stored content may be labeled Available offline. The current
bounded raster/manifest caches cannot make that promise.
