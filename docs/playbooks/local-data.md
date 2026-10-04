# Local data

The product local-data owner lives in `packages/shared/src/localData/`. Feature
read models query committed records independently of remote synchronization.
The implementation plan is [Product local-first](../plans/2026-10-04-lumoralingo-local-first-implementation-plan.md).

## Durable ownership

- Mobile stores `client-data/client-data.sqlite` under the private document root.
  It borrows the existing OP-SQLite connection/executor, with DELETE/FULL rather
  than disposable-cache durability. Missing native storage is a save failure.
- Desktop main owns `userData/client-data/client-data.sqlite`, WAL/FULL, independently
  of the Python sidecar. Renderer access uses bounded, validated typed IPC, never SQL.
- Browser uses the separate `lumoralingo-client-data` IndexedDB database. Read/write
  transactions request strict durability; unavailable storage cannot become an
  in-memory successful save.
- Business records, pending operations and sync checkpoints have no TTL. Normal
  cache cleanup and cache repair never open or delete this database.
- Existing Reading/page bookmarks, audio downloads and progress outboxes retain
  their owners. Register/delegate them instead of copying their pending work.

Records and their checkpoint commit in one transaction. Local mutations and their
operation intent also commit atomically. Operations use stable retry identities
and monotonic local sequences. Acknowledgment retires only its exact operation
and sequence; newer pending edits protect their local projection from ingestion.
Conflicts/restrictions preserve pending payloads without replaying them.

Local pagination uses deterministic order plus entity ID. Both SQLite and
IndexedDB compare the same UTF-16 ordering. Remote batches upsert known entities;
absence from an offset page is never a deletion. Domain code must supply explicit
tombstones or a validated complete snapshot before retiring membership.

## Retained representations

Content delivery opt-in and tickets use v3. The public resolution shape stays v1.
The backend admits exact content before adding `X-Lumora-Local-Retention: v1`,
`X-Lumora-Content-Key`, `X-Lumora-Content-Revision`, an ETag, and
`Cache-Control: private, max-age=0`. The same fields bind direct and negotiated
200/206/304 responses; a 304 never repairs a missing file without an unconditional
read. Descriptor/capability/renewal/error envelopes remain no-store. Transport
caches are bypassed; only the scoped application owner persists approved bytes.

Managed cover catalog URLs now use `v` as the publication revision, and the route
rejects a different revision instead of returning newer bytes under that URL.
Chapter keys include the exact requested source and sentence representation; the
body's revision must agree with the retention header. Worker v3 validates signed
image/PDF retention headers and derives chapter headers from signed controls after
completed-body validation. Old ticket versions are rejected. Signing-key derivation
is unchanged; deploy the paired Worker/backend/client cutover together after gates.

Stored content has an explicit `retention.kind: revision` marker bound to its ETag.
This marker bypasses time-based display/expiry, while existing byte/LRU budgets
still apply. `retainUntil` is only a deadline for unmarked temporary rows; marked
rows store their actual validation time there, never a fabricated future time.
SQLite adds a nullable JSON marker transactionally; old rows stay temporary.
Mobile reusable bytes/indexes live in private `client-content/` beneath Documents.
Warm image leases remain bounded and finite. Transient acquisition failure cannot
withdraw verified stored bytes; authoritative denial stays a separate owner action.

## Native retained access

AuthService writes a retained local binding only after successful `/auth/me`
verification. It contains scoped identity and safe display fields, no credentials,
roles or entitlements. Its key and lifetime are independent of the 24-hour cached
session lease. Mobile and Desktop enable this capability at bootstrap; browser
retains the existing authentication contract.

An expired token clears network credentials without revoking retained access.
Explicit logout, account removal and confirmed revocation retire the applicable
binding. A stored account profile alone and a decoded JWT alone cannot create a
binding. Account selection always captures a new runtime; late work must not
publish into a subsequent A → B → A activation.

Retained local access does not authorize network operations or admin privileges.
Remote work still passes through the existing authenticated transport. Desktop
Local-Only remains a separate stable profile and continues using its existing
loopback/local owners without an internet gate.

## Preparation and observation

`LocalDataRuntime` owns activation, scoped notifications, refresh cooldowns,
bounded metadata/asset preparation and command replay. Recipes do one bounded
batch and yield; checkpoints survive restart. Foreground reads query local storage
without a connectivity probe. Query observes local data with `networkMode: always`;
remote synchronization has its own lifecycle and failure state.

A successful network response is not a durable receipt. Preparation can claim
ready only after committed metadata and essential content are present. A failed
refresh does not hide committed data or prevent local pagination.

## Catalog and Reading owners

`features/podcast.ts` merges subscriptions, feed pages and batch/detail/history
metadata into scoped entities. Progress previews remain optional and never supply
playback authority. Full records survive partial ingestion; subscription membership
is published only after the complete response commits. Local windows and remote
acquisition have separate identities and error states.

`features/library.ts` persists directory/entities/membership; shelf responses carry
server-verified open targets bound to canonical item and document revision. The
shared resolver uses those targets before requesting an online resolution. Explicit
Library Entry removal hides local membership while retaining learning content.
Absence from a filtered or offset response cannot retire membership.

Reading unit directories retain exact document revisions. The same directory
reader backs both platforms. Web/Desktop uses the existing Reading bookmark
controller and lifecycle, including local restoration and conditional replay;
review authority remains a separate boundary. Home projects Reading Continue from
that bookmark store and saved entry metadata. It does not create another cursor.

Preparation shares the existing foreground/connectivity lifecycle. One metadata
and one small-asset slot rotate across feeds, libraries, thumbnails and active
Reading neighbors. Media/content readiness is checked by reopening through its
owner. Image-only units remain partial until their essential images are present.
Podcast backend artwork supplies content-hash-bound retention; temporary fallback
and discovery bytes retain their separate policy. React Query admission preserves
revision-retained results without changing validation timestamps.

## Activity and statistics

Reading, visual reading and Sentence Study share `ContentActivityBuffer`: measured
intervals split at actual calendar boundaries, use stable event IDs across retries,
and drain in requests of at most 300 seconds. Local acceptance follows a committed
activity record plus operation; the server claims the receipt and increments totals
in the same transaction. Resume remains with its existing owner.

Podcast v3 sessions start locally and retain the playback source context separately
from listening intervals. Android Media3 opt-in v3 playback measures activity in the
native `PodcastActivityStore`, transfers exact interval IDs to the shared journal,
and acknowledges only after commit. V3 native progress facts cannot also enter the
legacy position-based activity catch-up. Older shells retain the v2 path. A rebuilt
native shell is required to qualify the new timing owner. Review-active v2 events
use the activity journal, not both this journal and the general analytics queue.

Statistics snapshots use one database view for canonical daily data, daily feed
records, window boundaries and the complete set of inclusion identities. Server
snapshot artifacts expire after 15 minutes; client contributions have no TTL.
Acquisition commits bounded pages, then publishes one active checkpoint after every
page is stored. An expired/incomplete acquisition leaves the previous snapshot
visible. Transport acknowledgment never suppresses a local contribution: only an
exact inclusion in that visible snapshot does. Review milliseconds merge before
flooring. Offline date rollover reprojects known days and reports partial coverage;
UI exposes the saved as-of time. Cleanup only removes superseded sync artifacts.

## Verification

Exercise the same record/checkpoint, admission, pagination and operation-receipt
contract against native SQLite and browser IndexedDB. Device qualification must
use ordinary preparation, real process restart and the supported native artifacts.
Track implementation separately from executed qualification; record commit/build
identities and preserve failed results. See the implementation plan's acceptance
matrix and [Post-change verification](post-change-verification.md).
