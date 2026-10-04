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

## Verification

Exercise the same record/checkpoint, admission, pagination and operation-receipt
contract against native SQLite and browser IndexedDB. Device qualification must
use ordinary preparation, real process restart and the supported native artifacts.
Track implementation separately from executed qualification; record commit/build
identities and preserve failed results. See the implementation plan's acceptance
matrix and [Post-change verification](post-change-verification.md).
