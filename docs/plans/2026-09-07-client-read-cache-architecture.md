# Client Read Cache Architecture

## Decision

LumoraLingo keeps business authority separate from rebuildable client read
caches.

- Remote mode uses the FastAPI service and PostgreSQL as the source of truth.
- Desktop Local-Only mode uses the managed Python sidecar and its business
  SQLite database as the source of truth.
- Web, Desktop, and Mobile may persist bounded read models and raster media to
  improve repeat navigation, cold restart, and temporary-outage behavior.
- Client caches never become write authorities and are never a replica of the
  complete business database.

This design preserves the existing remote development workflow: Web and Desktop
can connect to a configured remote backend without starting a local Python
backend. Desktop and Mobile cache stores are embedded and require no separate
service command.

## Why

Home, Sources, readers, players, review previews, statistics, artwork, and page
images usually change less often than users revisit them. A remote-only read path
made each visit wait for network and image decoding, produced visible placeholder
transitions, and made temporary outages unnecessarily disruptive.

The chosen model serves an eligible local value first, then validates it against
the current backend when required. It improves perceived latency without changing
the authority of mutations, authentication, progress, downloads, or background
jobs.

## Data Ownership

| Data                                     | Authority and writer                           | Local representation                         | Clear behavior                 |
| ---------------------------------------- | ---------------------------------------------- | -------------------------------------------- | ------------------------------ |
| Remote business data                     | FastAPI services writing PostgreSQL            | Bounded client projection                    | Rebuildable                    |
| Desktop Local-Only business data         | Managed Python sidecar writing business SQLite | Optional client projection                   | Business database is preserved |
| JSON read models                         | Current backend or Local-Only sidecar          | IndexedDB or cache SQLite                    | Rebuildable                    |
| Covers and page images                   | Versioned content/media response               | Cache Storage or private files plus an index | Rebuildable                    |
| Explicit audio downloads                 | Download owner                                 | Platform download store                      | Preserved by cache clearing    |
| Pending mutations and outboxes           | Domain-specific writer                         | Domain-owned durable store                   | Preserved by cache clearing    |
| Active jobs and transient provider state | Backend/domain owner                           | Not restored as completed data               | Never inferred from cache      |

The Desktop cache SQLite file is owned by Electron and is distinct from the
Python-owned Local-Only business database. Mobile uses Expo SQLite without a
Python process. Web uses browser storage and does not require SQLite WASM.

## Platform Adapters

| Platform | JSON/index storage   | Raster media storage                             | Coordination boundary          |
| -------- | -------------------- | ------------------------------------------------ | ------------------------------ |
| Web/PWA  | IndexedDB            | Cache Storage                                    | Web Locks and BroadcastChannel |
| Desktop  | Electron-main SQLite | Private files exposed through an opaque protocol | Trusted preload IPC            |
| Mobile   | Expo SQLite          | Private application files                        | Native storage adapters        |

Shared policy and read orchestration live in
`packages/shared/src/clientCache/`. Platform adapters provide atomic storage;
they do not choose policy, authority, or identity.

## Identity And Admission

A cache scope contains the normalized backend deployment identity and the
authenticated account ID, or the explicit Desktop Local-Only profile ID. A
resource key additionally contains its domain, representation version, stable
resource ID, response-varying parameters, and bounded page identity.

Bearer tokens, refresh tokens, temporary signed URLs, provider messages, local
paths, and arbitrary response fields are not cache identities and must not be
persisted in projections.

Protected cache restoration requires a previously verified account/backend
binding with an intact authentication lease. First sign-in requires the backend.
A cache hit never renews authentication. Confirmed revocation or denial removes
protected display; a temporary network failure does not become logout.

## Read Lifecycle

1. Resolve the current scope and canonical resource key.
2. Read only that resource; never hydrate an entire library at startup.
3. Publish a fresh entry immediately and skip network unless validation is
   forced.
4. Publish a display-eligible stale entry, then validate with ETag or
   Last-Modified.
5. On `304`, renew validation without replacing the payload. On `200`, validate
   the projection and commit it atomically.
6. On temporary failure, keep eligible data visible with explicit retry state.
7. On `401`, `403`, `404`, `410`, or confirmed revision replacement, retire the
   affected projection and prevent automatic resurrection.

Retention may outlive display eligibility so validators can be reused. Retained
but expired data is not displayed as successful content.

## Concurrency And Invalidation

- Equal scoped reads share one bounded in-flight request.
- Scope changes cancel old work, including account A to B to A transitions.
- Storage generations reject commits started before clear, denial, replacement,
  or account retirement.
- Mutations invalidate explicit domains only after the authoritative write
  succeeds. A learning-state mutation does not evict unrelated media.
- Cross-window or cross-renderer notifications retire matching visible owners
  without rebroadcast loops.
- Storage work is bounded and cannot hold a network request inside a SQLite or
  IndexedDB transaction.
- A failed clear blocks disk restoration until a complete scope cleanup succeeds.

## Bounded Scope

The cache contains ten explicit domains: navigation, podcast catalog, player
core, reading core, dictionary, statistics, visual content, completed OCR result,
review preview, and user-state preview. Each has finite freshness, display,
retention, entry-count, total-byte, and single-entry limits. Only the first three
pages of an eligible query family may persist.

Raster caches have independent limits and atomic file publication. Covers and
bounded page images are eligible; documents, arbitrary URLs, audio downloads,
and whole-library prefetch are not.

The maintained values and operational rules are in
[Client Read Cache](../playbooks/client-read-cache.md). Domain-specific shape and
revision rules remain in the matching Podcast, Reading/EPUB, Comic, PDF, OCR,
Dictionary, and Review playbooks.

## Rejected Alternatives

- Replicating PostgreSQL database pages into a client SQLite database.
- Making the client cache a second writer for business data.
- Caching every GET response through a global interceptor.
- Persisting bearer tokens or signed media URLs as resource identities.
- Treating preview cache as an explicit offline download.
- Clearing downloads, outboxes, playback state, or Local-Only business data with
  disposable read-cache controls.
- Requiring a cache daemon or local Python backend in ordinary remote mode.

## Failure And Recovery Boundary

Corrupt or incompatible cache storage must fail open to the selected backend and
remain independently clearable. Successful business reads must not fail because
their cache commit failed. File publication is atomic, orphaned files are
reclaimed, and a damaged Desktop client cache can be rebuilt without replacing
the Local-Only business database.

Desktop Local-Only business backup and restore use SQLite's Online Backup API and
the rules in [Desktop Local-Only Recovery](../playbooks/local-recovery.md). Copying
live SQLite files directly is not a supported backup strategy.

## Maintained Verification

Changes must cover the affected shared policy, platform adapter, domain consumer,
and packaged runtime. Use the canonical gates in:

- [Client Read Cache](../playbooks/client-read-cache.md)
- [Backend Testing](../playbooks/backend-testing.md)
- [Frontend And Mobile Testing](../playbooks/frontend-mobile-testing.md)
- [Desktop Runtime And Release](../playbooks/desktop-runtime-release.md)
- [Desktop Linux Sandbox And Release](../playbooks/desktop-linux-sandbox-release.md)

Per-run logs, screenshots, package hashes, device identifiers, pass counts, and
temporary-environment transcripts belong in `docs/local/` or `.local/`, not in
this decision record.
