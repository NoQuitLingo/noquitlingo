# LumoraLingo — Product-wide local-first implementation plan

> **Implementation update, 2026-10-06:** see [the final cross-platform qualification report](2026-10-06-local-first-final-qualification.md) and [current handoff](2026-10-04-local-first-handoff.md). The specification/baseline and original acceptance checklists below are historical planning records; they are not substituted for the report's executed evidence or release boundaries.

**Status:** Proposed implementation specification, ready for review and subsequent implementation.  
**Prepared:** October 3, 2026.  
**Repository:** `lumoralingo/lumoralingo`.  
**Verified baseline:** `dev` at `1fe497ba85ef90d6c3323719314886b1f36a03e6`. [^R01]  
**Primary acceptance platforms:** Mobile and packaged Desktop.  
**Web scope:** Shared data behavior and existing browser storage; no new offline-launch guarantee.  
**Implementation status:** This document does not represent implemented changes or passing runtime tests.

> Build a product whose eligible features read and write local data normally, with the network responsible for synchronization. Define behavior once in each shared feature module—not separately in screens, components, platforms, or request call sites.

## Contents

1. [Decisions and scope](#1-decisions-and-scope)
2. [Verified baseline and gaps](#2-verified-baseline-and-gaps)
3. [Target architecture and ownership](#3-target-architecture-and-ownership)
4. [Storage policies and lifetimes](#4-storage-policies-and-lifetimes)
5. [Feature declarations and registration](#5-feature-declarations-and-registration)
6. [Persistence, identity, and schema](#6-persistence-identity-and-schema)
7. [Shared read and refresh lifecycle](#7-shared-read-and-refresh-lifecycle)
8. [Delivery and revision-based updates](#8-delivery-and-revision-based-updates)
9. [Offline account access](#9-offline-account-access)
10. [Record synchronization and local pagination](#10-record-synchronization-and-local-pagination)
11. [Product-wide preparation](#11-product-wide-preparation)
12. [Local writes and synchronization](#12-local-writes-and-synchronization)
13. [Whole-product coverage matrix](#13-whole-product-coverage-matrix)
14. [Feature-specific implementation requirements](#14-feature-specific-implementation-requirements)
15. [Mobile, Desktop, and Web integration](#15-mobile-desktop-and-web-integration)
16. [Preventing future coverage gaps](#16-preventing-future-coverage-gaps)
17. [Migration and implementation sequence](#17-migration-and-implementation-sequence)
18. [Acceptance tests](#18-acceptance-tests)
19. [Performance, storage, and diagnostics](#19-performance-storage-and-diagnostics)
20. [Completion checklist and handoff](#20-completion-checklist-and-handoff)
21. [Source references](#21-source-references)

---

## 1. Decisions and scope

### 1.1 Agreed direction

| Decision                                 | Implementation consequence                                                                                                                                            |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product-wide local-first behavior        | Every data-bearing feature must be inventoried and declared. The four initially reported failures are not the scope boundary.                                         |
| No new offline product controls          | Do not add an offline-mode switch, “Keep available offline” button, or new download/settings experience in this project. Preserve existing download controls.         |
| High-level declarations are acceptable   | Shared presets provide defaults; feature/resource declarations provide identity, safe projection, preparation, and domain-specific mutation behavior.                 |
| One registration per feature             | Screens consume its shared read models and actions. Platform adapters are injected once at bootstrap.                                                                 |
| Automatic preparation                    | Prepare eligible data and dependencies incrementally without blocking navigation or requiring users to visit every view first.                                        |
| No age-based expiry for suitable content | Versioned covers, chapter artifacts, and similar reusable content remain usable until replacement, explicit withdrawal, corruption, or budget eviction.               |
| Simple update mechanisms                 | Typed local change events, throttled metadata refresh, revisions/ETags, and explicit deletion semantics. No mandatory WebSocket system.                               |
| Pre-release migration                    | Replace old paths feature by feature and remove superseded owners. Avoid a permanent compatibility framework. Preserve existing user-created data and pending writes. |
| Web remains included at the data layer   | Do not disable shared local-data behavior in `apps/web`, because Desktop uses that runtime too. Offline browser shell startup is a separate, deferred commitment.     |

### 1.2 Non-goals

This is not a database replacement, a generic server-database replication system, an automatic HTTP interceptor, or a new ORM. Do not introduce CRDTs, a generic dependency-graph engine, a universal event-sourcing platform, or arbitrary SQL over renderer IPC.

Do not automatically download every podcast/audiobook/video, run cloud generation during preparation, or copy the entire server corpus to each device. “Local as much as possible” means broad feature coverage with explicit dependencies and bounded acquisition—not unlimited storage or computation.

Do not make cloud-only actions appear successful offline. Purchases, first-time remote authentication, server processing, and new cloud AI requests remain online operations. Their eligible completed results may be retained separately.

### 1.3 Completion standard

A feature is locally supported only when its complete advertised local journey works: entry, navigation, data reads, required assets, applicable mutations, restart, and synchronization. A populated cache table or an online screenshot is not sufficient.

Data never transferred to a device cannot be available on that device offline. Preparation and coverage records must represent this honestly, even without introducing new product controls.

## 2. Verified baseline and gaps

The following findings come from the pinned source snapshot and maintained playbooks. They are not device reproductions. Some playbook protocol details lag the implementation; use the pinned code as the authority for actual wire formats.

| Area                        | Current behavior                                                                                                                                                                                                  | Required change                                                                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shared cache                | `ClientReadCache`, `CacheResource`, read hooks, media ownership, conditional requests, scopes, generations, and platform adapters already exist.                                                                  | Extend these mechanisms; do not add a competing cache. [^R02] [^R03]                                                                             |
| Native persistence          | Mobile cache storage uses OP-SQLite/private files. Electron owns its client cache; the Python sidecar separately owns Local-Only business data.                                                                   | Reuse the current adapters and preserve the business/cache separation. Do not plan against an outdated Expo SQLite assumption. [^R04]            |
| Browser/Desktop composition | `webClientCache.ts` selects IndexedDB or Desktop bridges.                                                                                                                                                         | Maintain one shared data interface, with platform composition at bootstrap. [^R05]                                                               |
| Cache lifetime              | Navigation, podcast catalog, and statistics generally have one-day display limits; reading core has seven days. Retention can exceed display eligibility.                                                         | For migrated resources, separate refresh scheduling from local usability and retention. [^R06]                                                   |
| Pagination                  | Only a three-page prefix is durable in the existing HTTP-page cache. Refresh failures can prevent source/podcast `loadMore` calls.                                                                                | Durable catalog records and local queries; refresh errors must not block local pagination. [^R07] [^R08] [^R09]                                  |
| Managed content delivery    | Managed cover and negotiated chapter delivery require `private, no-store`; fetch helpers propagate non-cacheability.                                                                                              | Revise the delivery contract for explicitly retainable content before changing expiration. [^R10] [^R11] [^R12]                                  |
| Image failures              | Managed transport errors can become terminal withdrawals and trigger storage clearing.                                                                                                                            | Preserve verified usable content on connectivity failures; maintain fail-closed behavior for authoritative denial and rejected new bytes. [^R10] |
| Reading entry               | Home already routes directly. Normal Mobile Reading has a durable bookmark path; Library generally calls `sourcesApi.openItem()` first. Web/Desktop bookmark integration is incomplete according to the playbook. | Shared local open-target resolution plus completion of platform integration. Do not add an unnecessary Home-only bypass. [^R13] [^R14] [^R15]    |
| Statistics                  | Day/week/month are distinct request identities/windows, including date/timezone/locale parameters. Podcast rankings are window aggregates.                                                                        | Canonical daily records plus per-podcast daily records, or an interim set of all supported snapshots. [^R16]                                     |
| Authentication              | `CACHED_SESSION_LEASE_MS` is 24 hours; cached-session restoration checks scope, age, and subject.                                                                                                                 | Separate retained local-data access from online authentication. Content without expiry still cannot solve an expired auth gate by itself. [^R17] |
| Preparation                 | `ClientReadCache.prefetch` already exists and can wait for an attempted persistence operation; resolving does not necessarily mean “stored.”                                                                      | A product-wide coordinator should call existing owners and record actual durable outcomes. [^R04]                                                |
| Mutations                   | A central URL-pattern map selects invalidation domains. Some progress/domain stores already have durable synchronization.                                                                                         | Feature-owned typed effects; delegate existing write protocols instead of introducing duplicate queues. [^R18] [^R04]                            |

The old client-read-cache playbook deliberately describes a disposable optimization and prohibits some behavior requested here. This plan intentionally changes those contracts **for migrated resources**. Update the playbook alongside the implementation, rather than weakening its existing safeguards incidentally.

## 3. Target architecture and ownership

```text
Mobile UI                       Web UI / Desktop renderer
    \                                      /
     +----- Shared feature read models and actions -----+
                              |
                    Feature data registry
                              |
             Shared local-data runtime / coordinator
                  /              |              \
       Durable domain       Existing content    Existing write,
       repositories         and temporary      playback, download,
                            cache owners        and local-engine owners
                  \              |              /
                       Platform adapters
                 /               |                \
        Mobile OP-SQLite,   Electron main,      IndexedDB / existing
        business stores,   scoped IPC/files     browser storage
        private files
                              ^
                Authenticated synchronization / delivery
```

### 3.1 Responsibilities

| Layer                       | Owns                                                                                                          | Must not own                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Screen/component            | Rendering and user interaction                                                                                | SQL, cache keys, request retry rules, platform cache selection                   |
| Shared feature module       | Data shapes, resource identities, domain operations, local projections, required assets, preparation recipes  | Native filesystem details or a separate screen-specific cache                    |
| Shared runtime              | Policy resolution, scoped scheduling, deduplication, common read states, change notifications, adapter wiring | Guessing permissions, business conflicts, review ratings, or asset relationships |
| Durable repository          | Local records, indexes, short transactions, query semantics                                                   | HTTP calls inside transactions                                                   |
| Content/media owner         | Verified files, leases, content revisions, quotas, safe publication                                           | User-state synchronization or deletion of user-owned originals                   |
| Existing domain write owner | Its established bookmark/progress/download/import protocol                                                    | A second queue for the same operation                                            |
| Platform adapter            | Safe persistence and transport capabilities                                                                   | Feature-specific decisions that differ between Mobile and Desktop                |

### 3.2 React Query remains useful

Keep React Query as the live observation/request-lifecycle layer. Do not use a global React Query persister as the durable business database. Mounted observations may hold snapshots, but the durable repository/content owner determines what survives restart.

Local repository reads must not be paused merely because the internet is unavailable. Existing cache-backed hooks already use `networkMode: "always"` for this purpose. Remote synchronization remains separately connectivity-aware; do not set every raw HTTP query to “always.” TanStack documents these network-mode distinctions. [^R19] [^E01]

### 3.3 Proposed code placement

New names below are proposed, not symbols already implemented at the baseline.

```text
packages/shared/src/localData/
  contracts.ts                 # Feature/resource/policy interfaces
  policies.ts                  # Small shared policy presets
  registry.ts                  # Typed, static feature registration
  runtime.ts                   # Composition over existing owners
  preparation.ts               # One coordinator, bounded resumable jobs
  changes.ts                   # Typed, scoped change notifications
  testing/                     # Reusable contract test suites
  features/                    # Feature declarations beside/linked to owners

packages/shared/src/clientCache/
  ...existing implementation... # Retained for content/temporary reads

packages/shared/src/hooks/
  ...existing read models...    # Migrate implementations, keep useful interfaces
```

Keep feature repositories beside the relevant shared feature code where practical. `localData` is a cohesive shared module, not a requirement to relocate all existing business logic. Avoid circular imports between `localData`, `clientCache`, hooks, and API types; keep shared policy types in a low-level file.

## 4. Storage policies and lifetimes

### 4.1 Four presets

| Preset              | Appropriate data                                                                         | Read behavior                                        | Retention                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `versioned-content` | Covers, chapter artifacts, transcript revisions, page images, compiled dictionary assets | Use the matching verified local revision immediately | No age expiry; bounded eviction for reusable content, except existing explicitly retained/user-owned assets |
| `synced-records`    | Library/episode metadata, notes, bookmarks, settings, vocabulary, learning records       | Query local records; synchronize separately          | No disposable TTL; deletion and compaction follow domain rules                                              |
| `temporary`         | Discovery/search responses, temporary job status, disposable previews                    | Existing cache-backed reads                          | Finite freshness/display/retention rules remain valid                                                       |
| `online-only`       | New cloud generation, purchase, first sign-in, server processing                         | Execute only through its online owner                | Do not persist credentials or treat a failed request as queued success                                      |

These are policies, not four new databases. A feature can contain resources from several presets. Never give an entire “Podcast” or “AI” module one blanket cache rule.

### 4.2 Independent concepts

- **Freshness/check interval:** When to ask whether mutable metadata changed.
- **Content revision:** Which exact immutable representation the local bytes belong to.
- **Retention/eviction:** Whether reusable data remains under the storage budget.
- **Access admission:** Whether the current account/runtime may open it.
- **Local completeness:** Which required records/assets are actually present.

Do not encode all five in one expiry timestamp.

Represent indefinite content retention explicitly, for example `retention: { kind: "revision" }`, not `Infinity`, a huge number, or a fake future validation time. Keep finite in-memory/warm-cache lifetimes: releasing a warm bitmap is not deletion of the disk asset.

### 4.3 Policy resolution

Use `shared preset → feature default → explicit resource override`. Resolve the effective policy at registration. Require every resource to have a resulting policy, safe projection, and supported platform declaration.

An `online-only` exception must include a short reason. New fields are not automatically persisted because an API schema grows. A resource must intentionally project them.

Temporary results may still expire. Durable learning records and unsynchronized commands may not be evicted by ordinary cache cleanup. Synced catalog records can be retired by explicit domain retention decisions; never make that look like a fully synchronized empty library.

## 5. Feature declarations and registration

### 5.1 Small external interface

Each shared feature module exports its declaration, read models, and actions. Register it in one static registry at app composition. Screens should not import the registry or choose an adapter.

The declaration needs only these categories:

| Category    | Required information                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------- |
| Identity    | Feature/resource ID, representation/schema version, stable entity identity and true response-varying parameters |
| Persistence | Preset, safe projection/validation, repository or existing owner                                                |
| Updates     | Refresh/sync function, revision/validator mapping, relevant typed changes                                       |
| Preparation | Bounded recipes and explicit required/optional dependencies                                                     |
| Commands    | Existing owner delegation, or a declared local-first/online-only operation with reconciliation semantics        |

Do not require every declaration to implement every mechanism. Supply helpers for common record, versioned-content, and temporary-resource cases.

### 5.2 Illustrative declaration

This shows the intended interface, **not paste-ready code**. Helper names and imported repositories/owners must be implemented or mapped to actual modules during the pilot.

```ts
export const podcastData = defineFeatureData({
  id: "podcast",
  defaults: { scope: "account", policy: "synced-records" },

  resources: {
    feeds: records({
      repository: feedRepository,
      project: projectFeed,
      refresh: refreshSubscriptions,
    }),
    episodes: records({
      repository: episodeRepository,
      project: projectEpisodeMetadata,
      refresh: refreshEpisodeCatalog,
    }),
    transcript: versionedContent({
      identity: transcriptIdentity, // Episode + audio identity + transcript revision.
      owner: transcriptContentOwner,
      project: projectTranscript,
    }),
    transcriptionJob: temporary({
      resource: transcriptionJobResource,
    }),
  },

  commands: {
    savePosition: delegateCommand(existingPodcastProgressOwner),
    requestTranscription: onlineCommand({
      execute: requestTranscription,
      reason: "Requires server/provider processing",
    }),
  },

  preparation: [
    syncMetadata(prepareSubscriptions),
    prepareRecent(prepareRecentEpisodeMetadata),
    prepareDependencies(prepareEpisodeDependencies),
  ],
});
```

Both clients then use a shared read model such as `usePodcastFeedReadModel(feedId)`. Its internal runtime is injected once. No `if (mobile)` branches or per-screen `localStorage` calls are necessary.

### 5.3 Two important limits

Registration cannot infer missing data dependencies or make server-only functionality local. The module still defines those domain facts.

Static registration/type checking also cannot prove all feature journeys are covered. Pair declarations with import guardrails and behavioral tests described in section 16.

## 6. Persistence, identity, and schema

### 6.1 Keep business data outside disposable caches

The current client cache can be cleared or rebuilt. Do not put the only copy of notes, bookmarks, pending operations, or a durable library catalog into a store whose repair routine drops all rows. [^R04]

Use existing business stores when they already own the data. For new durable catalog/aggregate records, add a small separate local-data store with matching Mobile/Desktop schemas and a browser adapter. A proposed native filename is `client-data.sqlite`; finalize it against the actual storage layout before implementation.

Do not migrate all existing MMKV/IndexedDB bookmark and download owners merely to make the architecture look uniform. Delegate first. A future migration is justified only by a concrete correctness or maintenance benefit.

### 6.2 Minimum logical records

Create tables/object stores when their feature migrates, not all in the foundation PR.

| Logical record                          | Required properties                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Library items                           | Scope, stable item identity, safe metadata, collection membership, revision hints, local open target |
| Library units                           | Item/document revision, ordered canonical unit IDs, navigation and content references                |
| Podcast feeds                           | Scope, feed identity, safe metadata, subscription state with provenance                              |
| Podcast episodes                        | Scope/feed/episode identity, publication order, safe detail metadata, audio/transcript identities    |
| Statistics daily                        | Scope, timezone/calendar contract, date, category totals, coverage/snapshot identity                 |
| Statistics podcast daily                | Scope, timezone/calendar contract, date, feed identity, listening totals                             |
| Sync/preparation checkpoints            | Scope, feature/job identity, recipe version, cursor, coverage, successful synchronization metadata   |
| New pending commands, only where needed | Scope, operation ID, entity, typed payload, basis/server version, local sequence, retry/ack state    |

Use typed repository queries and appropriate indexes, for example `(scope, feed_id, published_at, episode_id)`. Avoid storing one entire library in one JSON row or hydrating all records into a global store.

SQLite and IndexedDB implementations must agree on pagination order, tie-breaking, search normalization, filters, and empty/partial results. Domain repositories may expose different query methods; no universal query-builder language is required.

### 6.3 Identity rules

Durable identity must include:

```text
stable deployment/profile identity
+ account identity where applicable
+ feature/resource identity
+ representation/schema version
+ stable entity ID
+ exact content revision and variant where applicable
+ parameters that genuinely change stored content
```

Continue using the existing canonical scope helpers. Desktop Local-Only uses its stable profile identity, not the changing sidecar port. An admission epoch belongs to live ownership and cancellation, never the persistent key. [^R04]

Do not include credentials, expiring capability URLs, local paths, current timestamps, or presentation-only locale changes in content identity. Include locale/explanation language only when it changes the actual content. Include timezone in timezone-dependent aggregate identity.

A parsed JWT subject is a consistency check, not evidence that a new identity has been authenticated.

### 6.4 Transactions and publication

All record upserts and corresponding checkpoint advancement happen in the same short transaction. A network response received but not committed must not advance coverage.

Business writes must acknowledge local success only after their required durable commit completes. Keep actual native completion ownership when a UI deadline expires; a timeout is not proof of rollback or corruption.

File publication cannot be made atomic with SQL by holding a database transaction open during download. Use this recovery-safe order:

```text
Download to owned temporary file
→ Verify identity, type, size, and required digest
→ Atomically publish an opaque final file
→ Transactionally attach the file reference/manifest
→ Notify observers
→ Later reclaim unreferenced temporary/orphan files
```

A crash can leave an orphan, but must not leave a “ready” record pointing at an unpublished file. Preserve active leases during cleanup. Existing file/driver owners already implement significant parts of this discipline; extend them. [^R04]

### 6.5 Migrations

Version durable schemas separately from disposable cache formats. Migrate transactionally and test with populated databases, not just fresh installs.

Old temporary rows may be discarded only through their existing safe cleanup path. Old durable state/pending commands must be preserved or imported with verified ownership and completion. Do not set old `validatedAt` values to now to make old entries appear eligible.

## 7. Shared read and refresh lifecycle

### 7.1 Observable state

Expose availability separately from refresh outcomes. A minimal internal read state should represent:

```ts
// Proposed shape; adapt existing hook return values rather than duplicating them.
type LocalReadState<T> = {
  data: T | undefined;
  availability: "ready" | "partial" | "missing" | "restricted";
  refresh: "idle" | "running" | "deferred" | "failed";
  persistence: "committed" | "pending" | "failed" | "not-applicable";
  coverage?: { complete: boolean; cursor?: string; asOf?: string };
};
```

Not every field needs product UI. The distinction is required for correct hooks, diagnostics, and acceptance tests. A missing optional cover must not make book metadata unavailable.

### 7.2 Read algorithm

1. Capture account/profile admission, resource identity, and cancellation ownership.
2. Read eligible local data through its registered owner. Do not wait for a network probe.
3. Publish usable local data immediately. Paginate local records independently of synchronization.
4. When appropriate, enqueue a deduplicated refresh or missing-content acquisition.
5. Validate remote results and persist through the same owner; publish scoped changes after commit for durable repositories.
6. Reject late results from retired scopes, changed revisions, or old request generations.
7. Keep already usable data when an ordinary refresh fails. Mark refresh failure separately.

For an online cold miss, a validated remote response may still render before optional reusable-content persistence finishes. It must not be marked durably prepared until commit verification succeeds. This preserves first paint without falsely claiming offline readiness.

### 7.3 Error classification

| Failure                                    | Behavior                                                                                                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offline, DNS, timeout, ordinary remote 5xx | Keep usable local data; defer/retry synchronization with backoff.                                                                                               |
| Cancellation or retired account/runtime    | Ignore late completion; do not relabel as corruption or delete another owner's data.                                                                            |
| Local file missing                         | Mark only that asset absent; fetch when possible. Keep unrelated metadata usable.                                                                               |
| Rejected new bytes / integrity mismatch    | Reject/quarantine candidate; no unverified raw/native fallback. An independently verified previous revision may remain only where domain/access policy permits. |
| Confirmed source access denial/withdrawal  | Restrict affected data and apply the precise authoritative cleanup policy.                                                                                      |
| Changed document revision                  | Keep identities separate; do not overlay old progress/transcripts onto new content.                                                                             |
| Storage full or failed commit              | Do not claim local save/preparation success. Preserve existing records and unsynchronized data.                                                                 |

Do not classify every HTTP `401` alike. Distinguish rejected/expired delivery capabilities, online session refresh failure, and authoritative account revocation. A token that needs renewal is not a command to delete all local files.

Do not infer permanent deletion from a CDN error, transient provider failure, or a record absent from a partial page. Use a validated domain response.

## 8. Delivery and revision-based updates

### 8.1 Fix persistence permission before changing TTL

The current managed cover and chapter paths enforce `private, no-store`, and the current fetchers correctly mark such responses non-cacheable. Changing `displayMs` or prefetching more often cannot repair that conflict. [^R10] [^R11] [^R12]

HTTP `private` excludes shared HTTP caching; it does not mean the same thing as `no-store`. A response with `no-store` must not simply be retained by an ordinary cache. Validators/304 responses address freshness and transfer reuse, not permission to retain credentials. [^E02]

**Selected implementation direction:** extend the existing delivery protocol to distinguish ephemeral control information from explicitly retainable content. Do not introduce an alternative provider/CDN/cache framework.

| Response/data                                           | Proposed contract                                                                                                                         |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Delivery descriptor, capability, renewal/error envelope | Remains private/no-store; never persist the envelope, capability, or expiring route.                                                      |
| Eligible content bytes                                  | Backend explicitly permits local persistence for the exact selected representation. Use cache directives compatible with that permission. |
| Content not approved for retention                      | Remains no-store/transient; declaration must not pretend it is offline-capable.                                                           |
| Local record projection                                 | Persist only the approved domain shape under account/profile scope; no arbitrary raw response storage.                                    |

An appropriate starting response policy for approved bytes is `Cache-Control: private, max-age=0`, with explicit backend-originated local-persistence metadata bound to the selection. This is a **proposed wire contract**, not a header currently supported by the code. Do not apply it to control envelopes. Keep ordinary HTTP freshness handling distinct from opening an installed application-owned artifact under local admission.

Review credential partitioning, `Vary` requirements, and transport cache behavior for every authenticated HTTP path. Do not allow browser/OS URL caching to serve one account's bytes to another. The application-owned scoped asset store remains the owner; use transport cache bypass where necessary without confusing a fetch request's cache mode with response persistence permission.

### 8.2 Protocol implementation checklist

1. Trace the active backend and Worker delivery routes and the current negotiation version from code. Some playbook examples mention an older version.
2. Add a validated retainability contract issued by the authenticated backend and bound to resource identity, revision, and variant. An arbitrary external image response cannot grant this permission.
3. Update server-only and negotiated delivery consistently. A fallback must not change selection or persistence authority.
4. Preserve short-lived capabilities, omission of session credentials at the edge, redirect restrictions, byte bounds, strong validators, and digest checks.
5. Update `chapterDelivery.ts`, `coverDelivery.ts`, `conditionalJson.ts`, and `conditionalImage.ts` together with server/Worker tests. No global “ignore no-store” exception.
6. Preserve no-store behavior for legacy/unapproved responses. An allowed marker accompanying `no-store` is a conflicting response, not permission to save it.
7. Version the protocol if the existing decoder would reject the new shape. Use one coordinated, tested pre-release cutover; do not leave two permanent delivery implementations.
8. Verify actual response headers and durable files through the real supported transport, not only mocked Fetch responses.

Backend delivery code belongs under the existing content/storage ownership described in the S3 and content playbooks. Client preparation must not be confused with the server's storage read-ahead/materialization caches. [^R20]

### 8.3 Book cover algorithm

Use a stable cover identity such as:

```text
scope + bookId + coverVariant + representationVersion + coverRevision
```

The backend must change the cover revision when any represented bytes change, including cover replacement or thumbnail-generator changes. Prefer existing authoritative revision/digest fields. A timestamp alone is insufficient unless the backend guarantees it changes for every relevant representation change.

Algorithm:

1. Read the book metadata and its current known cover reference locally.
2. Open matching verified local bytes, if present, without a network request or age check.
3. Refresh the book metadata under the feature's normal schedule.
4. An unchanged cover revision causes no image download.
5. A changed revision enqueues the new asset. Verify and publish it before atomically changing the active local reference.
6. Keep the previous usable cover during ordinary replacement failure, provided there is no authoritative withdrawal.
7. Release/reclaim the old unreferenced revision after readers release their leases, under the budget policy.

Store `desiredRevision` separately from the last committed `availableRevision` where needed. Never mark an old file as the new revision merely because metadata changed.

Missing bytes, even for an unchanged revision, require acquisition. A `304` is not an image body; missing-entity repair performs one unconditional request for the same representation.

### 8.4 Generalization to other content

| Content               | Identity requirement                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------- |
| Chapter               | Document/artifact revision + canonical unit ID + representation variant/schema            |
| Transcript            | Episode/book identity + exact audio asset identity + transcript revision + representation |
| Page image/OCR result | Document revision + page/region identity + result/version where applicable                |
| Dictionary            | Installed dictionary/source identity + dictionary version + entry identity                |
| Generated explanation | Input/content identity + explanation language + relevant generation/result version        |

Do not preserve an old transcript as though it matches newly replaced audio. Do not restore a bookmark into a different document revision without the existing domain's validated mapping/reconciliation.

An already opened document may remain pinned to its admitted revision where the domain permits. After discovering a new revision, never return old units under the new identity. Prepare the new dependency set, use an explicitly versioned retained path, or report the missing/restricted state through existing feedback. Cover replacement continuity does not authorize mixing document revisions.

For revisionless external resources, retain a token-free source identity and use conditional requests when validators exist. Otherwise periodically refetch and compare a verified local digest. Do not claim immutable behavior for a mutable URL merely because it has not changed recently.

## 9. Offline account access

### 9.1 Existing hidden limit

At the baseline, ordinary protected cached display depends on a 24-hour cached authentication lease. Existing explicit-download owners have more limited retained-media admission outside that lease. [^R17] [^R04]

Therefore multi-day offline support needs an intentional auth integration. Do not “fix” it by setting `CACHED_SESSION_LEASE_MS` to infinity or letting cache hits renew authentication.

### 9.2 Proposed target for native clients

Introduce or generalize an **auth-owned retained-local-access binding** for previously verified Mobile/Desktop accounts. Reuse the existing account/profile and explicit-download ownership model where possible; do not create an unrelated second account registry.

The binding permits opening eligible local records/artifacts and accepting supported local writes while that saved account is selected. It does not authorize network requests, purchases, cloud generation, administration, or new content acquisition.

For approved retained personal/local data, the binding does not expire merely because an access token or disposable cached-session lease ages. Explicit logout, account removal, a locally recorded revocation, or authoritative resource withdrawal blocks the applicable access. Restricted/licensed resources may have a separate domain-approved offline validity period; content TTL must not accidentally decide that policy.

This is a deliberate security/product contract change and must pass auth review in the foundation phase. Until it is implemented and tested, report multi-day offline support as incomplete even when content persistence tests pass.

### 9.3 Required behavior

| Situation                                          | Local behavior                                                                                                                          | Network behavior                                                   |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| First use/new remote account                       | No invented local authenticated identity                                                                                                | Requires online verification                                       |
| Previously verified native account, network absent | Open approved retained data; local writes use scoped owners                                                                             | Defer remote work                                                  |
| Access token expires                               | Do not delete local data solely due to token age                                                                                        | Authenticate/refresh normally before future requests               |
| Account A → B → A                                  | Retire each runtime epoch; re-admit only the selected saved binding                                                                     | Reject late A/B work and credentials from retired epochs           |
| Explicit logout/account removal                    | Revoke local admission according to account policy; preserve/delete business files only through their existing explicit ownership rules | Retire credentials and in-flight work                              |
| Confirmed revocation/withdrawal                    | Restrict the exact affected scope/resource; preserve pending user changes in a non-replayable/quarantined state where appropriate       | No automatic replay until valid authority exists                   |
| Desktop Local-Only                                 | Use the stable local profile and its business owners                                                                                    | Do not require internet connectivity for loopback/local operations |

Do not derive cloud entitlements or admin authority from stale saved profile fields. Do not use an unverified JWT payload to create the binding. An offline device cannot discover a remote revocation until it reconnects; acknowledge that tradeoff rather than imply immediate remote revocation enforcement offline.

Keep the current browser authentication behavior initially. Native retained access is not an excuse to expand browser authentication promises or bypass online validation.

## 10. Record synchronization and local pagination

### 10.1 Separate local browsing from remote acquisition

The local repository owns saved library/episode records. Local pagination reads its indexes. Remote synchronization acquires more records and updates the repository.

Expose separate internal answers to:

- Are more matching records stored locally?
- Does the remote collection indicate additional data exists?
- Is local coverage complete, partial, or unknown?

An offline failed remote refresh cannot prevent returning the next local page. A missing remote page cannot erase existing local results.

Keep the existing finite HTTP-page cache for genuinely temporary query families. Do not remove its three-page protection globally and assume that creates a durable catalog. [^R07]

### 10.2 Initial synchronization

Start with ordinary bounded pagination through existing endpoints. Persist each validated batch and its checkpoint together. Deduplicate by stable identity; preserve a deterministic sort order and tie-breaker.

Each feature's checkpoint records a recipe/schema version, query/collection identity, received coverage, cursor where supported, and last successful synchronization. Do not advance it on a failed commit.

For large libraries, populate progressively without retaining all pages in memory. Existing server pagination is the transport; local indexed rows are the browsing representation.

### 10.3 Updates from this device and other devices

Use four mechanisms:

| Mechanism                                               | Purpose                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| Typed local change event                                | Notify local projections immediately after accepted local change/commit. |
| Throttled startup/foreground/reconnect synchronization  | Discover changes made elsewhere.                                         |
| Revision/ETag comparison                                | Avoid retransmitting unchanged content or metadata when supported.       |
| Explicit deletion result or validated complete snapshot | Remove/retire known remote records accurately.                           |

A refresh marks data due for synchronization; it does **not** first delete the durable rows. Replace the destructive invalidation behavior only for migrated durable resources. Retain the existing safety behavior for confirmed clears/denials and unmigrated paths.

### 10.4 Deletion and collection consistency

Do not infer deletion from a failed request, a single missing offset page, filtered search results, or a top-N list.

Use existing explicit removal notifications/endpoints where available. Otherwise reconcile membership only after a successful complete authoritative enumeration. Under concurrent mutation, require a collection snapshot/version fence before deleting by absence. Without a stable fence, upsert safely and keep uncertain membership until explicit verification.

This can begin with a small collection revision/snapshot token where deletion correctness needs it; it does not require a universal sync engine. Add a deletion feed or incremental cursor only when real scale or correctness requires one.

Offset pages may overlap after insertions. Deduplicate by stable IDs; do not let an old later response overwrite a newer observed revision. Limit parallel requests per collection where versions cannot establish ordering.

### 10.5 Partial records and search

A subscription/feed card may provide only a summary. Mark its shape/coverage accordingly; do not synthesize a “fully fetched episode” from title and ID alone.

Whenever another trusted endpoint supplies fuller episode/library metadata, ingest it through the same repository. A detail screen can then open it without requiring its exact historical detail-page cache key.

Local search operates on saved records. Remote search can augment results while online. Keep authoritative filter membership separate from “these entities happen to exist locally.” In particular, missing progress state is unknown—not automatically unplayed or unfinished.

## 11. Product-wide preparation

### 11.1 One coordinator, domain-owned recipes

The coordinator replaces scattered timers and independent speculative loops. It is not another content store or a second download service.

Provide four recipe helpers:

| Recipe                | Intent                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `syncMetadata`        | Small records needed for browsing, navigation, and local projections                     |
| `prepareRecent`       | Active/recent content and likely immediate successors                                    |
| `prepareDependencies` | A finite list of required/optional assets for one exact content identity                 |
| `delegateLargeAsset`  | Existing explicit download/import/local-engine owners with their established constraints |

A recipe is normal domain code returning bounded work and a continuation/checkpoint. Do not create a declarative graph language. Dependencies are explicit finite references, not recursive network discovery.

### 11.2 Triggers

Use existing runtime lifecycle and feature activity events:

```text
Account/profile activation
App foreground/reconnection
Throttled timer while foreground and endpoint-reachable
Relevant accepted local mutation / authoritative remote update
Feature becomes active
Content is opened or navigation context changes
```

The root runtime owns listeners. Avoid one network/AppState listener per card, resource, or feature instance. Cold local restoration precedes optional preparation.

Internet connectivity is not the same as reachability of a Desktop sidecar. A local adapter or loopback data source may continue serving data while internet is disabled. Route synchronization by source capability, not a global `isOnline` ban.

### 11.3 Priority and bounds

Initial defaults are engineering starting points, not measured performance guarantees. Centralize them in policy code.

| Work                                    | Initial policy                                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| User-initiated missing-content read     | Highest priority; never wait behind a large preparation backlog                                                                         |
| Pending durable user writes             | High priority when authority/reachability permits; domain ordering remains intact                                                       |
| Active content dependencies             | Next priority                                                                                                                           |
| Metadata and recent content preparation | Lower priority; yield to foreground work                                                                                                |
| Large speculative media                 | Off by default; existing downloads/local policies remain in charge                                                                      |
| Preparation scheduling                  | One coordinator; initially one metadata job and one small-asset job at a time                                                           |
| Request capacity                        | Preparation must share existing owner limits, not multiply them per feature; reserve foreground capacity                                |
| Refresh cooldown                        | Begin with a shared five-minute mutable-metadata preset, immediate eligible mutation refresh, and feature overrides only when justified |

Account activation/reconnection may make overdue work eligible; repeated lifecycle events must coalesce rather than restart every job. Explicit user refresh still works through its owner. Use capped backoff with jitter for remote failures; no tight offline loops.

Checkpoints allow fair round-robin progress across subscribed feeds/collections. A single large feed must not monopolize the metadata job indefinitely.

### 11.4 Domain preparation defaults

| Data                          | Automatic preparation                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Library/subscription metadata | Progressively synchronize eligible catalog records; do not require scrolling to retain already known records.                                              |
| Covers                        | Prepare small thumbnails progressively with current/recent content first; full-size artwork only when useful.                                              |
| Reading                       | Active chapter, navigation metadata, previous chapter where useful, and initially the next two known navigable units within byte budgets.                  |
| Visual reading                | Manifest/index plus a bounded nearby page window and essential page assets.                                                                                |
| Podcast                       | Feed metadata and a bounded recent episode catalog for every subscribed feed; persist every fuller episode record received through supported entry points. |
| Transcript/study content      | Active/recent eligible completed results; never trigger generation as a side effect of preparation.                                                        |
| Dictionary                    | Installed local sources remain available; retain eligible results/assets according to dictionary version and rights.                                       |
| Statistics                    | Canonical supported history coverage and per-podcast daily aggregates, not only the currently visible tab.                                                 |
| Notes/vocabulary/settings     | Synchronize small eligible user records through their domain owners.                                                                                       |
| Review                        | Prepare eligible item content and approved local session/evidence dependencies, subject to the domain contract.                                            |

“All subscribed feeds” does not mean “all historical episodes and all audio.” Bound the initial episode window per feed; grow saved coverage as users browse or domain policy schedules more.

### 11.5 Preparation completion

A preparation result should distinguish `ready`, `partial`, `deferred`, `storage-failed`, `restricted`, and `cancelled` internally.

`ready` requires committed metadata and all dependencies designated essential for that specific operation. Reading text may work without optional artwork; an image-only page cannot.

`ClientReadCache.prefetch()` settlement currently proves an attempt settled, not that it stored successfully. Add a typed commit/preparation receipt or verify via the owning persistence interface. Do not introduce sleeps or a second writer to guess readiness. [^R04]

On process restart, recheck manifests/files and resume incomplete checkpoints. Do not assume timers or OS background execution will run after the application is suspended or killed.

## 12. Local writes and synchronization

### 12.1 Preserve established owners

Reading/page bookmarks, podcast progress, audio downloads, and other existing domain stores retain their protocols. Register their capabilities and lifecycle hooks; do not mirror their pending operations into a second universal outbox. [^R04] [^R15]

For a new local-first command without an existing owner, use a small durable operation journal. Keep the local state change and pending intent atomic in the same storage owner.

```text
Validate local command and current scope
→ Transactionally persist local change + pending operation
→ Publish local change
→ Retry delivery under current network authorization
→ Apply authoritative acknowledgment/reconciliation
→ Retire only the acknowledged operation/version
```

An accepted local change is not server acknowledgment. A late acknowledgment cannot delete a newer pending change.

### 12.2 Minimum operation contract

| Field/behavior            | Requirement                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------- |
| Operation identity        | Stable unique operation ID reused on retries                                                      |
| Scope                     | Stable deployment/account/profile binding                                                         |
| Entity and operation type | Allowlisted domain identity and command name                                                      |
| Basis                     | Expected server/content version where required                                                    |
| Local ordering            | Domain-local monotonic sequence or existing CAS/version mechanism; not device wall-clock ordering |
| Payload                   | Explicitly validated minimum command data; no credentials/raw errors                              |
| Retry                     | Classified retryability, bounded backoff, cancellation ownership                                  |
| Acknowledgment            | Exact operation/version receipt and an idempotent server effect                                   |
| Conflict                  | Domain-defined reconciliation, not an infrastructure guess                                        |

Server idempotency must prevent duplicate effects even when delivery succeeds but the response is lost. Reuse existing endpoints that already provide this; add the smallest domain-specific support where absent.

### 12.3 Domain conflict rules

| Domain                        | Rule                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading/page position         | Preserve existing revision/basis checks and intentional-navigation semantics. “Furthest position wins” and device-clock wins are forbidden. |
| Listening position/completion | Delegate existing owner; preserve audio identity and intentional replay/completion rules.                                                   |
| Notes                         | Conditional version update; preserve conflicting text rather than silently discard it.                                                      |
| Vocabulary/favorites          | Typed set/add/remove operations with domain ordering; distinguish an intentional removal from missing state.                                |
| Study-time events             | Stable event/session identities and additive deduplication; derive time from actual activity records, not bookmark movement.                |
| Review                        | Record supported evidence using the domain contract. Server-owned scheduling/rating rules stay with their existing owners.                  |

Do not queue arbitrary POST/PUT requests. Cloud generation, purchases, destructive processing, and operations without defined replay semantics remain online-only until deliberately designed.

### 12.4 Business durability

Do not inherit a disposable-cache durability mode and claim guaranteed business-write persistence under every failure. Review native database configuration and existing MMKV/CAS guarantees explicitly. Qualify process termination separately from device power loss.

If required local persistence fails, use existing failure feedback and retain an in-memory retry only as best effort; do not report the operation durably saved.

## 13. Whole-product coverage matrix

This is the required starting inventory, not a claim that every listed current route was exhaustively audited. Phase 0 must enumerate actual Mobile/Web/Desktop routes, data hooks, endpoint wrappers, mutations, and asset owners, then reconcile this matrix. Repository ownership guidance covers the major domains below. [^R21]

| Domain                                    | Local target                                                         | Preparation and updates                                                                | Explicit limits                                                                                    |
| ----------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Home/Continue                             | Local projections from saved catalog and progress/open targets       | Recompute from typed domain changes; enrich from remote sync                           | Never present a preview as live progress authority                                                 |
| Library/collections                       | Saved metadata, details, local search/filter/pagination              | Progressive catalog sync, collection membership, thumbnails                            | Server index rebuild/AI organization stays online unless a local owner already supports it         |
| EPUB/plain-text Reading                   | Saved units, TOC/navigation, resume, supported notes/lookup          | Current/recent/neighbor units and assets by revision                                   | Missing units cannot be invented; parser migrations remain revision-aware                          |
| Sentence Study                            | Saved content and eligible exercises/results                         | Prepare active/recent study material                                                   | Do not bypass current live gates without implementing local state/evidence semantics               |
| Podcast subscriptions/feed/details        | Saved feeds and episode detail records                               | Subscriptions plus recent/fetched catalog data                                         | Audio availability is separate from metadata                                                       |
| Podcast playback/intensive listening      | Retained audio, matching transcript, progress and supported evidence | Reuse download/player owners; prepare eligible transcript data                         | Streaming/new transcription/Live CC requires the appropriate available engine or network           |
| Audiobooks                                | Saved book/chapter metadata, retained audio, transcript and resume   | Existing Local-Only/download/mirror owners; metadata and recent transcript preparation | Do not create a second audio downloader                                                            |
| PDF/comics/visual reading                 | Saved manifest and available pages, bookmarks, saved OCR             | Nearby essential assets, revision-bound OCR results                                    | Cloud OCR/new image processing stays online; original files stay with their owners                 |
| Dictionaries/contextual lookup            | Installed dictionaries and eligible saved lookup results             | Versioned dictionary/result dependencies                                               | Do not auto-import arbitrary proprietary datasets or require a full dictionary-engine rewrite here |
| Vocabulary/wordbooks/mastery              | Saved lists, supported edits and local highlighting inputs           | Small-record synchronization and typed changes                                         | Preserve distinctions between local edits and authoritative review scheduling                      |
| Notes/annotations/bookmarks               | Read/edit supported local records                                    | Local-first writes and conditional sync                                                | Conflict safety; no TTL eviction of user notes                                                     |
| Review/learning plans                     | Saved material, approved local evidence/session behavior             | Prepare content needed for eligible upcoming/active sessions                           | Cached due queues are not fresh server scheduling authority                                        |
| Statistics/calendar/rankings              | Local supported windows and new offline activity                     | Canonical aggregates plus correctly reconciled local events                            | Missing history is unknown, not zero                                                               |
| Voice/scenario/conversation practice      | Saved history/material and local drafts where appropriate            | Eligible completed results and installed local engines                                 | New cloud conversation, scoring, synthesis, or recognition remains capability-dependent            |
| YouTube/video                             | Saved metadata, permitted transcript/study material and progress     | Small-data preparation through existing owners                                         | No automatic third-party video downloader or rights bypass                                         |
| AI explanations/images/TTS/OCR results    | Approved completed results tied to inputs/revisions                  | Retain reusable results; synchronize publication metadata                              | Preparation must not initiate paid/provider work                                                   |
| Settings/profile/preferences              | Saved preferences needed to render/use the app                       | Domain-owned local edits and sync                                                      | Secrets stay in credential stores; stale roles/entitlements do not authorize privileged work       |
| Imports/uploads/source processing         | Existing local originals and supported local import state            | Resume appropriate existing journals; sync resulting metadata                          | Server upload/processing is online; never evict the user's only original                           |
| Downloads/playlists/favorites             | Existing retained media and eligible saved lists                     | Delegate transfer owners; local-first list mutations when designed                     | Failed downloads do not become “available”; no replacement of existing retention semantics         |
| Search/discovery                          | Local search plus temporary online discovery                         | Temporary query caching; ingest selected safe entities into repositories               | Global search coverage cannot be claimed offline                                                   |
| Auth/billing/admin/provider configuration | Existing local profile where authorized                              | Auth-owned retained binding; online verification when required                         | No offline purchase, admin authority, provider secret cache, or fabricated authentication          |

A domain with a missing local mutation protocol is **partially supported**, not automatically exempt. Record its remaining work and acceptance test. Whole-product completion requires closing eligible gaps or documenting a genuine capability/security reason.

## 14. Feature-specific implementation requirements

### 14.1 Pilot: Podcast browsing on both native platforms

Use feed/detail browsing as the first end-to-end pilot. It exercises records, images, pagination, updates, and platform adapters without first rewriting media playback.

Implement feed/episode repositories and safe ingestion from subscriptions, feed pages, recent/history/favorites/download metadata where available. All paths must converge on the same entities; partial rows must not overwrite fuller records with missing fields.

`usePodcastFeedReadModel` reads local records and requests eligible sync independently. Opening saved detail does not require a successful jobs/status/progress query. Keep optional progress/subscription/job data separate from content availability.

Connect existing playback/download resolution, preserving the distinction between a display preview and an authoritative playback input. A downloaded episode must not require a fresh server detail request just to resolve an already validated local playback target.

Pass: subscribe/fetch normally online → disconnect → open feed → inspect saved episodes → paginate locally → restart offline → repeat on Mobile and packaged Desktop.

### 14.2 Library, Home, and Reading

Create one shared open-target resolver. Use it for Library, Home Continue, reading history, and chapter navigation. Persist canonical source IDs, document revisions, supported modes, and known unit relationships from trusted results.

Replace the unconditional Library `openItem` HTTP prerequisite for locally resolvable items. Keep online resolution as the miss/unsupported-mode path. Do not guess a route from a filename or silently use an alias for another revision. [^R14]

Home already navigates directly; focus on making its target/content/bookmark available. Build its Continue projection from the appropriate local progress/catalog owners rather than saving a screen-owned duplicate. Complete Web/Desktop integration of the established Reading bookmark controller. [^R13] [^R15]

Retain TOC/open targets and current/neighbor unit content through ordinary preparation. Maintain exact unit revision relationships and protected document asset resolution. Essential image-only chapter assets must be prepared before calling that chapter locally complete.

Keep the opened viewport stable while background bookmark reconciliation runs. Never reset a missing/unknown bookmark to zero and persist that value as though it were intentional navigation.

### 14.3 Covers and visual assets

Update common image owners and hooks once, not every card. Pass a canonical structured asset reference through the feature module; platform resolution returns an opaque local URI when present.

Existing virtualized-cell identity and image-lease behavior must remain intact. A recycled card may not display an old item's bitmap, nor drop a valid cover merely because its component remounted. [^R10]

Cover freshness is replaced by metadata-version checks for migrated immutable resources. Warm memory may still expire; disk content does not expire by age. No raw delivery URL fallback after an integrity/authority error.

### 14.4 Statistics

Current windows are day/30 days, week/84 days, and month/365 days. Preserve these semantics and the current timezone/week-boundary/category behavior by comparing against the backend, rather than introducing a different aggregation definition. [^R16]

**Interim step:** prepare all currently supported response variants and retain honest snapshot dates. This improves availability but is not the final record-based model.

**Target:** persist canonical daily activity totals and daily totals per podcast for the supported history window. Aggregate presentation locally; locale changes affect labels, not stored numerical identity.

The existing yearly daily response is useful input but its window-level podcast ranking cannot reconstruct an arbitrary shorter-window ranking. Add the missing daily-by-feed representation through a small typed backend endpoint/extension. Do not distribute a 365-day total proportionally across days. [^R16]

Define in the backend schema: date range inclusivity, timezone, calendar/grouping contract, category units, snapshot/as-of value, coverage, and reconciliation acknowledgment. Paginate large per-feed data; do not download all raw historical events merely to render statistics.

Local offline study events update device projections immediately. To merge with synchronized server aggregates without double-counting, the response must identify which local events are included in that **same aggregate snapshot**. Reuse an existing equivalent receipt if available. Otherwise add a domain-specific included-operation acknowledgment or contiguous per-device sequence watermark with precise semantics.

Transport success alone does not prove an event is already included in a later aggregate. Keep acknowledged-but-not-yet-reflected contributions separate until the aggregate receipt confirms inclusion. Do not compare client/server wall clocks to guess it.

Test every category supported by the current backend, both listening modes, window edges, DST, midnight, incomplete days, changed timezone, and partial coverage. Do not invent missing backend categories or treat unknown coverage as zero.

### 14.5 Review and Sentence Study

The baseline explicitly keeps some live state gates, and Reading/Sentence/Podcast review have distinct ownership rules. [^R04] [^R21]

Migrate deliberately: distinguish saved content, eligibility/queue projection, local session/evidence, and authoritative scheduling. Prepare content broadly; enable offline evidence submission only after its idempotent replay and revision semantics exist.

Do not make `stateReady = true` globally, compute server-owned ratings/due dates in the UI, or migrate Podcast onto another scheduling substrate as a side effect of caching. A stale queue can support browsing/prepared work only under an explicit domain contract.

### 14.6 Remaining domains

For each matrix row, reuse the same declaration/adapter/contract-test pattern. Add only domain repositories/projections/recipes that are actually needed. Existing local capabilities should be registered and tested—not reimplemented to fit a uniform folder layout.

## 15. Mobile, Desktop, and Web integration

### 15.1 Mobile

Use the existing OP-SQLite connection/executor ownership and private-file adapters. Open lightweight required metadata storage during bootstrap without waiting for synchronization. Initialize heavier page/image stores lazily or through scheduled preparation.

Keep the durable bookmark/page-progress/native playback owners. Do not use a new database merely to duplicate their current authority. New catalog repositories can share the new local-data schema, with transactions and notifications adapted to the current native driver.

Local file access must not require a fresh bearer token. Remote acquisition still goes through the current authenticated transport. Preserve secure credential storage, canonical account scope, A→B→A fencing, and safe source URI resolution.

A native binding change requires a compatible rebuilt shell; do not claim a JS-only update adds a missing native driver. Storage unavailable must be distinguishable from empty data. [^R04]

### 15.2 Desktop

Support both existing modes explicitly:

| Mode               | Required behavior                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Remote account     | Local records/assets remain usable without the server and without starting Python merely to read an Electron-owned cache.                                    |
| Local-Only profile | Delegate business operations to existing sidecar/local-file owners; no internet gate for local work; stable profile identity survives loopback port changes. |

Electron main remains responsible for native client-data storage and file access. Add only validated, bounded, typed IPC operations needed by shared repository adapters. Preserve origin/frame checks and opaque file protocols. Never expose arbitrary SQL, paths, or filesystem roots to the renderer.

No silent browser-storage fallback in a Desktop environment where the required native bridge is missing. Surface the storage capability failure internally, preserve existing usable state, and avoid claiming native durability.

Treat the Desktop renderer's `apps/web` location as an implementation detail. Bootstrap selects Desktop capabilities; feature modules remain shared.

Packaged startup tests must use packaged assets. An external development/production web server serving the renderer does not prove that the installed Desktop application can start offline.

### 15.3 Browser Web

Keep the shared resource/read-model interfaces and existing IndexedDB/media adapters. Provide the new typed repository operations through the browser implementation where those features migrate.

Support an already loaded web session losing connectivity and reuse of committed data when the application can run. Retain existing PWA behavior, but do not introduce a new offline-launch SLA or service-worker project here. Service-worker shell/resource caching is a separate mechanism from domain data persistence. [^R05] [^E03]

Browser storage quota, denied persistence, or eviction must not be reported as “saved.” Degrade optional read caching gracefully; required local writes must return an actual save failure rather than disappear into an in-memory fallback.

Preparation defaults should use capabilities such as supported persistent storage and local-engine availability, not screen-level platform checks. Lower browser speculation budgets where justified; keep semantic behavior consistent for supported data.

## 16. Preventing future coverage gaps

### 16.1 Enforce the declaration path

Add a static registry and a development check for:

- Unique feature/resource IDs and valid effective policies.
- Safe schema/projection for every persistent resource.
- Identity/variant/revision requirements for versioned content.
- An explicit reason for online-only capabilities.
- A declared owner for each command; no accidental dual outboxes.
- A preparation declaration, or an explicit reason why on-demand acquisition is sufficient.
- Claimed platform adapters and attached contract-test fixtures.

Generate a lightweight coverage report from registration and migration status. Suggested states: `registered`, `migrating`, `qualified`, `partial`, `online-only`. This is an engineering artifact, not new product UI.

### 16.2 Import boundaries

For migrated feature UI/read-model entry points, restrict direct use of network/storage APIs outside approved owners. Cover raw `fetch`, `apiGet`/`apiPost`/`authFetch`, endpoint wrappers, direct SQLite/IndexedDB/MMKV access, and direct media URL sinks as appropriate.

Use AST-aware import/symbol checks or existing lint facilities, not a substring search that misses aliases. Allow legitimate infrastructure such as auth, transport, analytics, and registered online operations through documented boundaries.

Start with migrated directories and a finite legacy inventory. Tighten the rule as features move. New features cannot enter through the legacy exemption, and exemptions require an owner/reason/removal phase.

Avoid declaring victory based only on lint: network calls can be hidden behind helpers. Pair checks with endpoint/resource inventory review and behavioral journeys.

### 16.3 Typed change events

Publish scoped changes after local acceptance/commit or authoritative remote ingestion, as appropriate to the owner. Examples of proposed events:

```text
library.item.changed(itemId, revision)
reading.progress.changed(sourceId, localVersion)
podcast.episode.changed(episodeId, revision)
learning.activity.recorded(operationId)
settings.preference.changed(preferenceKey)
```

Events carry identity/version, not credentials or large content payloads. Subscribers select affected projections in feature declarations. Cross-runtime notifications follow committed storage changes, do not echo recursively, and retain durable generation/admission fencing.

Migrate `mutationInvalidation.ts` feature by feature. A migrated operation publishes its typed effect once; do not also run the old regex path and clear the same records. Unmigrated operations keep their existing behavior until cutover. [^R18]

### 16.4 New-feature checklist

A future feature PR must:

1. Define/register its shared data module, resources, policies, and supported local journeys.
2. Reuse or add the smallest typed repository/content owner needed.
3. Declare essential/optional assets and preparation behavior.
4. Implement local-first commands or explicitly online-only actions with reasons.
5. Use shared hooks/actions in both Mobile and Desktop UI; no per-screen persistence code.
6. Run the reusable local-data tests plus a feature-specific offline journey.
7. Update the coverage report and playbook if a reusable contract changes.

“Registered” does not mean qualified. The declaration is the integration point; the acceptance suite is the proof.

## 17. Migration and implementation sequence

Each phase must leave a coherent vertical slice. Do not create a parallel local-data framework, leave old consumers in place, and call the migration complete.

### Phase 0 — Rebase the inventory and contracts

**Tasks**

- Recheck `dev` against the baseline SHA; inspect all changed owners before applying this plan.
- Read root/domain `AGENTS.md` and relevant maintained playbooks.
- Enumerate routes, shared hooks, endpoint reads/mutations, files/media, direct storage calls, and existing pending-write/download owners across the product.
- Populate the coverage matrix with actual paths and current support status.
- Record intentionally changed contracts: disposable versus durable ownership, media/chapter persistence permission, native retained-account access, preparation policy, and invalidation semantics.
- Capture reproducible baseline scenarios for the four original failures.

**Deliverable:** Reviewed inventory and a scoped implementation map. No unclassified data-bearing feature. Unknown behavior is marked for verification, not assumed offline-capable.

### Phase 1 — Shared foundation and prerequisites

**Tasks**

- Implement the small policy/declaration/registration interfaces and compose over current owners.
- Add durable local-data storage migrations and adapter contracts only as required for the pilot.
- Separate local availability, freshness, persistence outcomes, and refresh errors.
- Implement native retained-local-access integration with auth review and multi-day tests.
- Revise delivery persistence permission and transport-error classification end to end.
- Add the coordinator, shared scheduling limits, checkpoint contract, and typed change events.
- Establish import boundaries and reusable test harnesses.

**Exit gate:** A declared test resource restores committed data on both native adapters; a failing refresh does not delete it; account/revision/clear fences still work. Approved content persists through the actual delivery path. No tests rely on ignoring no-store or silently extending cached-session timestamps.

### Phase 2 — Podcast browsing pilot

**Tasks**

- Implement feed/episode indexed records and shared ingestion.
- Migrate shared feed/catalog reads, local pagination/search, optional progress/job projections, and covers.
- Register metadata/recent/dependency preparation.
- Connect existing downloaded-audio resolution without replacing playback/download owners.
- Complete the same feature on Mobile and packaged Desktop, then adapt browser storage.

**Exit gate:** Normal online use and automatic preparation produce records/assets that survive offline process restart. Saved feed/episode details open; locally stored later pages remain usable after refresh failure.

**Design checkpoint:** Simplify the shared interface based on this real two-adapter implementation. Do not add generic callbacks for hypothetical future needs.

### Phase 3 — Library, Home, and Reading

**Tasks**

- Add catalog/unit/open-target records and local queries.
- Replace Library's mandatory network opening step where a local target exists.
- Build Home/Continue from registered local owners and connect the shared resolver.
- Prepare current/nearby units and essential assets.
- Complete Web/Desktop Reading bookmark integration using the existing protocol.
- Migrate cover identity/retention and chapter revision handling.

**Exit gate:** Browse beyond three local pages, open/resume through every supported entry point, navigate prepared units, save progress, restart offline, and reconcile after reconnect without viewport jumps or lost newer progress.

### Phase 4 — Statistics and local learning contributions

**Tasks**

- Prepare all existing supported snapshots as an interim improvement.
- Add canonical daily/per-feed representations and their backend schemas.
- Implement local aggregation/coverage and timezone-correct projections.
- Add/reuse an exact aggregate acknowledgment protocol for local activity contributions.
- Test device events, late server aggregation, retry, and partial-window behavior.

**Exit gate:** Day/week/month and podcast ranking work offline without first opening each exact view. Offline activity appears locally and is counted once after synchronization.

### Phase 5 — Remaining product modules

Migrate the remainder of section 13 in useful batches: visual/audio content; vocabulary/notes/settings; Sentence Study/review; saved AI/voice/video/import data. Register already-local owners rather than rebuilding them.

Each module needs the same complete journey tests and an explicit decision for unsupported operations. Do not stop when the four original screens pass.

**Exit gate:** Every actual feature is qualified locally, partially qualified with a specific remaining protocol/capability restriction, or explicitly online-only for a reviewed reason. All eligible gaps agreed in the inventory are closed before claiming product-wide completion.

### Phase 6 — Remove superseded paths and qualify release artifacts

- Remove obsolete page-specific cache state, timers, duplicate writers, and migrated URL-pattern invalidation rules.
- Remove legacy exemptions for migrated features.
- Update cache/auth/content/domain playbooks and onboarding documentation.
- Qualify non-debuggable Mobile and packaged Desktop, including Remote and Local-Only modes.
- Run supported browser interruption/regression tests.
- Record results and remaining limits against exact build/commit identities.

**Exit gate:** No permanent dual owner for migrated data. All required security, persistence, and feature journeys pass without retrying failed qualification runs into a pass.

### 17.1 Concrete existing touchpoints

| Existing area                                                                         | Planned action                                                                                                       |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/clientCache/types.ts`, `policies.ts`                             | Introduce/consume policy distinctions; retain compatibility only during migration.                                   |
| `clientReadCache.ts`, storage/eviction implementations                                | Separate refresh from destructive removal for migrated persistent content; preserve generation and commit ownership. |
| `hooks/useClientReadQuery.ts`, `useClientReadInfiniteQuery.ts`                        | Availability versus refresh failure; keep local restoration independent of connectivity.                             |
| `clientCache/media/*`, `hooks/useMediaReadModel.ts`                                   | Revision identities, permitted persistence, non-destructive transport failures, warm/disk lifetime separation.       |
| `clientCache/chapterDelivery.ts`, `conditionalJson.ts`                                | Retainable content protocol; keep ephemeral capabilities and verified revision binding.                              |
| `packages/api/src/auth.ts`, `cachedSession.ts` and platform auth integration          | Auth-owned retained local access distinct from online token/session authority.                                       |
| `hooks/usePodcastFeedReadModel.ts`, `useSourceLibraryReadModel.ts`                    | Local indexed records, local pagination, shared ingestion and sync.                                                  |
| `hooks/useReadingContentReadModel.ts`, Reading bookmark/progress owners               | Preserve existing domain protocol; finish platform parity and local entry dependencies.                              |
| `hooks/usePerformanceStats.ts`, statistics resource/backend contracts                 | Canonical local aggregates and precise local-event reconciliation.                                                   |
| `clientCache/mutationInvalidation.ts`                                                 | Incremental replacement with feature-owned typed changes.                                                            |
| `apps/mobile/src/lib/mobileClientCache.ts`, current native storage/files/auth owners  | Compose durable records and coordinator with existing OP-SQLite/business owners.                                     |
| `apps/web/src/lib/webClientCache.ts`, Desktop client-storage bridge, browser adapters | Common feature behavior, correct platform adapters, no accidental Desktop browser fallback.                          |
| `apps/desktop/src/shared/ipc.ts` and corresponding main/preload implementation        | Extend validated typed storage operations where necessary; keep renderer access constrained.                         |
| Backend content/delivery/domain owners                                                | Add retainability, revision/deletion metadata, aggregate receipts, or idempotency only where missing.                |
| Existing playbooks and test scripts                                                   | Update intentionally changed rules; retain existing safety/release gates.                                            |

Some backend/main-process implementation files must be selected during the inventory from the current ownership map; this document does not invent filenames or claim those exact routes were audited.

## 18. Acceptance tests

### 18.1 Reusable contract suite

Use deterministic unit/integration tests against the shared external interface and real adapter integration tests. Both native adapters must satisfy the same semantic contract. Browser tests cover its supported subset explicitly.

| ID  | Scenario                                                         | Required assertion                                                                                           |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| C01 | Resource registered without effective policy/projection/identity | Registration or CI fails.                                                                                    |
| C02 | Local hit with all remote requests blocked                       | Returns local data; no network prerequisite or retry spinner blocks it.                                      |
| C03 | Refresh fails after a usable local read                          | Data remains; refresh status changes without deleting durable rows.                                          |
| C04 | Versioned asset aged beyond old display/retention thresholds     | Same verified revision remains eligible under retained local admission; no timestamp renewal trick.          |
| C05 | Metadata refresh reports unchanged revision                      | No asset download; local file identity remains stable.                                                       |
| C06 | Metadata reports new revision; candidate download fails          | Previous allowed content remains; desired and available revisions stay distinct.                             |
| C07 | Candidate bytes have wrong digest/type/identity                  | Candidate rejected; no unverified fallback or relabeling.                                                    |
| C08 | Body is no-store despite an allow-persistence marker             | No durable/warm/native caching; conflicting contract is diagnosed.                                           |
| C09 | Cold restart after verified commit                               | Same scoped records/assets restore without prior JS/Query memory.                                            |
| C10 | Account A→B→A while reads/writes are delayed                     | Old epochs cannot publish, delete, or overwrite the re-admitted account's data.                              |
| C11 | Explicit logout/removal/authoritative withdrawal                 | Local admission and affected owners retire correctly; pending data obeys its preservation/quarantine policy. |
| C12 | Expired remote token and long offline native use                 | Approved retained content/local operations still work; cloud calls remain unauthorized/deferred.             |
| C13 | More than three pages committed                                  | Local pagination reaches every matching stored row despite remote errors.                                    |
| C14 | Partial page missing or concurrent remote insert                 | No false deletion, duplicates, or falsely complete coverage.                                                 |
| C15 | Local command delivered twice / ACK lost                         | One server effect; exact receipt clears only that operation.                                                 |
| C16 | New local edit while older ACK arrives                           | Newer pending state survives.                                                                                |
| C17 | Process ends during file publication/checkpoint commit           | No ready reference to incomplete bytes; checkpoint does not skip uncommitted records.                        |
| C18 | Disk full, unavailable driver, denied browser storage            | No false save/preparation success; existing durable data remains protected.                                  |
| C19 | Deadline expires before native operation completes               | Actual completion stays owned; no overlapping unsafe teardown or fabricated rollback.                        |
| C20 | Budget eviction with active readers/pending writes               | Evict only allowed reusable data; active leases/originals/pending writes survive.                            |
| C21 | Display locale changes without content-language change           | No unnecessary asset/catalog identity churn; presentation updates.                                           |
| C22 | Desktop sidecar port changes / internet off                      | Local profile data retains identity; local work is not suppressed by remote connectivity.                    |
| C23 | Normal cache clear/repair                                        | Durable business records and unsynchronized commands are not dropped by disposable repair.                   |
| C24 | Foreground/reconnect storms                                      | Coalesced bounded work; no per-feature multiplication of request limits.                                     |

### 18.2 Required feature journeys

**Library and covers:** Populate at least four pages through ordinary usage/preparation. Disconnect, scroll deeply and back, recycle cells, open details, restart, and repeat. Verify real covers where committed—not only generated placeholders or a non-empty card count.

**Reading:** Enter the same book through Home, Library, Continue/history, and a known next-unit action. Resume the same bookmark, read prepared neighbors, save intentional backward movement, restart, then reconnect. Verify exact document/source identity and no reset-to-zero or background viewport jump.

**Podcast:** Subscribe and fetch several feeds. Disconnect and open saved feed/episode details, including records first obtained from another supported list. Browse local later pages/search. Play downloaded audio, reject unavailable audio without breaking details, and use a matching saved transcript where supported.

**Statistics:** Visit only the default tab online while normal preparation runs. Disconnect, switch all windows, cross midnight, and add offline activity. Reconnect with delayed/out-of-order acknowledgments. Compare aggregate/category/feed results to backend golden fixtures and assert exactly-once contribution accounting.

**Other modules:** Each row of the coverage matrix must have at least one end-to-end local journey, plus a tested explanation/capability result for genuine online-only actions. Pure contract tests cannot prove optional dependencies were declared correctly.

### 18.3 Natural population versus prepared fixtures

Maintain two types of test:

1. **Deterministic persistence fixtures:** Populate through real public owner interfaces and verify commit receipts; useful for restoration/identity tests.
2. **Natural-use qualification:** Follow normal user actions with ordinary automatic preparation enabled. Do not secretly fetch every needed resource, inject SQL rows, or extend auth timestamps to create an offline pass.

A normal user-visible milestone before commit is not proof of interrupted-write durability. Record separately: data displayed, persistence committed, and data restored after restart. Test immediate termination both before and after actual commit; do not claim the pre-commit case guarantees preservation.

Simulated clocks are appropriate for deterministic expiry/auth tests, but do not label them physical long-duration device qualification. Record naturally aged native evidence separately where required. Never alter a real user's account data/time to make a test pass.

### 18.4 Build matrix

| Build/runtime                    | Minimum qualification                                                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Non-debuggable Mobile build      | Native SQLite/private files, real navigation, process restart without debugger/Metro dependence                          |
| Packaged Desktop Remote mode     | Packaged shell/assets, Electron main storage, remote backend blocked                                                     |
| Packaged Desktop Local-Only mode | Stable profile, local backend/file operation with internet disabled, sidecar lifecycle                                   |
| Browser                          | Existing application/session with network interruption, IndexedDB semantics, storage failure, no new shell-startup claim |
| Shared/adapter tests             | Deterministic identity, revision, transaction, failure, and synchronization cases                                        |

The existing first-paint/cache playbook documents important fixture limitations and qualification procedures. Extend those tests rather than interpreting externally served Desktop assets or a retained-memory screen as proof of packaged offline startup. [^R04]

### 18.5 Existing commands and proposed additions

Existing root gates at the baseline include: [^R22]

```bash
pnpm test:ci
pnpm typecheck
pnpm check:api-types
pnpm test:desktop:smoke
pnpm test:desktop:e2e
```

Documented cache integration journeys include: [^R04]

```bash
pnpm --filter @lumoralingo/desktop test:e2e:cache
pnpm --filter @lumoralingo/mobile test:e2e:cache
```

Follow the playbook's device, account, build-artifact, and restoration prerequisites. Use test accounts, not production credentials. Backend schema/endpoint changes require type generation and the applicable backend/PostgreSQL integration gates from `AGENTS.md`.

Proposed checks to add during implementation, **not existing commands claimed to work today**:

```text
local-data boundary/import check
feature/resource coverage report check
shared local-data contract suite
native adapter contract suites
product-wide offline journey suite
```

Run the full matching touched-area gates at each final handoff. Do not skip failing existing tests; update obsolete lifetime expectations only where the new reviewed contract intentionally changes them.

## 19. Performance, storage, and diagnostics

### 19.1 Performance requirements

Local-first must not turn startup into a complete-library load. Restore only required records and page/query results; initialize optional stores asynchronously. Keep input/scrolling responsive while preparation yields.

Do not decode a whole book, materialize every transcript, or read all image bytes into JavaScript to populate a list. Preserve streaming, existing size caps, native hashing/file ownership, and current virtualized rendering behavior.

Use central optional-work budgets. Measure shared physical concurrency and bytes, not only the number of coordinator jobs. Foreground and speculative paths must not each create their own maximum-size pools.

Choose final latency/memory budgets using the existing representative device and packaged Desktop baselines. The defaults in this plan are scheduling choices, not measured capacity claims.

### 19.2 Storage rules

Keep separate accounting for durable records, reusable content, existing explicit downloads/originals, and temporary work. Preserve existing content/media budgets initially; increase or repartition only after measurements show the current/recent working set is insufficient.

Reserve headroom for new candidate files and pending user writes. Replacement temporarily needs both old and new bytes. If space is unavailable, defer optional preparation rather than delete the user's only original or pending work.

No expiry does not imply unlimited retention. Evict unreferenced/least-recently-used reusable content under budgets; prioritize active/recent content. Eviction changes local completeness but not remote existence or access permission.

Missing usage information is unknown, not zero. Failed cleanup remains owned and accounted for until its real outcome is known. Cache controls must distinguish clearing disposable/reusable data from removing business records or retained originals.

### 19.3 Diagnostic dimensions

Extend existing diagnostic owners with fixed reason codes and counts:

```text
local_hit / local_missing / remote_fetch
not_prepared / partial_coverage / budget_evicted
no_store / retention_not_authorized
commit_pending / commit_failed / committed
access_restricted / account_retired
revision_changed / candidate_rejected / local_file_missing
refresh_deferred / refresh_failed / sync_acknowledged
```

Record preparation depth/coverage, queue pressure, storage outcome, and actual versus expected offline-capable resources per feature. Do not log tokens, capabilities, signed URLs, user learning content, raw error messages, or full filesystem paths.

Expose development reports through existing diagnostic/test facilities, not a new user-facing settings screen. Report “unsupported/not tested” explicitly rather than counting it as success.

### 19.4 Failure reports

A qualification report must include commit/build identity, platform/mode, fixture/population method, offline transition point, commit milestones observed, and failed assertion/reason. Preserve failed runs; do not rerun into a pass and discard the initial failure.

## 20. Completion checklist and handoff

### 20.1 Architecture gate

- [ ] Every actual data-bearing feature is inventoried and registered with an effective policy.
- [ ] Common presets, identity, persistence, refresh state, preparation, and adapter wiring are centralized.
- [ ] No migrated screen owns cache keys, local database calls, or ad-hoc network fallback rules.
- [ ] No universal GET cache or duplicate outbox was introduced.
- [ ] The shared interface has been exercised by both Mobile and Desktop, not only mocks.

### 20.2 Correctness and security gate

- [ ] Approved content can be retained under the real delivery contract; no-store remains respected elsewhere.
- [ ] Stable content has no age-based local disappearance, while update metadata and storage budgets still work.
- [ ] Native retained access is separate from online authentication and is reviewed/tested beyond the old 24-hour lease.
- [ ] Account switching, logout, revocation, revision changes, file corruption, and old callbacks remain fenced.
- [ ] Local pagination survives refresh failure; incomplete remote coverage cannot erase valid local records.
- [ ] Required writes are durably acknowledged and synchronized without duplicate effects or loss of newer changes.
- [ ] Statistics have exact inclusion/ack semantics; unknown coverage is not displayed as zero.

### 20.3 Product coverage gate

- [ ] Original Stats/Library/Home/Podcast failures pass on release-shape builds.
- [ ] All remaining eligible modules have local journey tests or explicitly recorded protocol/capability limitations.
- [ ] Automatic preparation is normal runtime behavior, not a hidden test fixture.
- [ ] Essential content dependencies are declared; “ready” means committed and usable.
- [ ] Existing download controls/local engines are reused; no unrequested new offline UI is added.
- [ ] Web retains shared data behavior without a new offline-shell guarantee.

### 20.4 Handoff instructions for implementation

Before editing, compare the current branch to the pinned baseline and reconcile this plan with changed code. Use existing domain playbooks and owners; source-code contracts outrank stale examples in documentation.

Implement by phase/vertical slice. Update the durable architecture playbook as intentionally changed policies land. Keep temporary experiments/reports separate from maintained contracts.

A suitable repository destination for this document is:

```text
docs/plans/2026-10-03-product-local-first-implementation.md
```

Suggested final handoff contains: the changed ownership map, completed coverage matrix, removed legacy paths, exact verification commands/results, and remaining limitations. Do not label the product local-first merely because the registry exists or four screens pass.

**Final design rule:** define domain behavior once; read usable local data normally; refresh mutable metadata; acquire bytes only when missing or changed; preserve durable user state; and prove complete local journeys on both native platforms.

## 21. Source references

Repository references below are pinned to the reviewed commit. They support the baseline findings; proposed interfaces, filenames, policies, and future tests above are implementation decisions, not claims that they already exist.

The module design follows the small-interface/shared-implementation approach discussed in the user-provided `codebase-design` skill. Apply that approach through the real Mobile/Desktop adapters and interface-level tests, not by adding abstractions for hypothetical consumers. [^E04]

[^R01]: [Reviewed commit `1fe497ba85ef90d6c3323719314886b1f36a03e6`](https://github.com/lumoralingo/lumoralingo/commit/1fe497ba85ef90d6c3323719314886b1f36a03e6). The `dev` branch head was verified through the connected GitHub API during preparation.

[^R02]: [CacheResource and storage contracts](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/types.ts); [shared cache exports](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/index.ts).

[^R03]: [ClientReadCache](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/clientReadCache.ts); [cache runtime composition](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/clientCacheRuntime.ts); [Mobile runtime](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/mobile/src/lib/mobileClientCache.ts).

[^R04]: [Client Read Cache playbook: ownership, auth, native storage, preparation, progress, and qualification](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/docs/playbooks/client-read-cache.md). Read its detailed domain links during implementation. Where protocol examples disagree with code, code takes precedence.

[^R05]: [Web/Desktop cache composition](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/web/src/lib/webClientCache.ts); [Desktop storage bridge adapter](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/web/src/lib/desktopClientCacheStorage.ts).

[^R06]: [JSON lifetime and quota policy](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/policies.ts); [media cache types and budgets](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/media/types.ts).

[^R07]: [Finite-page and cache policy](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/policies.ts); [infinite-query implementation](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/hooks/useClientReadInfiniteQuery.ts).

[^R08]: [Source Library read model](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/hooks/useSourceLibraryReadModel.ts).

[^R09]: [Podcast Feed read model](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/hooks/usePodcastFeedReadModel.ts); [Mobile feed detail screen](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/mobile/app/podcast/%5Bid%5D.tsx).

[^R10]: [Cover delivery](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/media/coverDelivery.ts); [conditional image fetch](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/media/conditionalImage.ts); [media cache owner](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/media/mediaReadCache.ts); [media read model](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/hooks/useMediaReadModel.ts); [Mobile cached cover component](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/mobile/src/components/CachedCoverImage.tsx); [shelf card](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/mobile/src/features/sources/screens/SourceShelfItemCard.tsx).

[^R11]: [Chapter delivery transport](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/chapterDelivery.ts); [Reading core resource](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/resources/readingCore.ts).

[^R12]: [Conditional JSON persistence classification](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/conditionalJson.ts); [ClientReadCache persistence](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/clientReadCache.ts).

[^R13]: [Mobile Home/Continue route behavior](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/mobile/src/features/nav/screens/NavScreen.tsx).

[^R14]: [Books Library opening behavior](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/mobile/src/features/sources/screens/BooksLibraryScreen.tsx).

[^R15]: [Reading bookmark controller](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/utils/readingBookmarkController.ts); [cached article reader](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/hooks/useCachedArticleReader.ts); [Reading content read model](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/hooks/useReadingContentReadModel.ts); [Mobile Reading cache boundary](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/mobile/src/features/reading/ReadingCacheBoundary.tsx).

[^R16]: [Performance hooks](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/hooks/usePerformanceStats.ts); [statistics representations](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/resources/statistics.ts); [granularity/window definitions](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/utils/performanceGranularity.ts); [Mobile Stats screen](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/apps/mobile/app/%28tabs%29/stats.tsx).

[^R17]: [Cached session restoration and 24-hour lease](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/api/src/cachedSession.ts); [AuthService](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/api/src/auth.ts).

[^R18]: [Current mutation-to-invalidation mapping](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/clientCache/mutationInvalidation.ts).

[^R19]: [Local restoration and Query network behavior](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/packages/shared/src/hooks/useClientReadQuery.ts).

[^R20]: [S3 storage and managed-file ownership playbook](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/docs/playbooks/s3-storage-foundation.md).

[^R21]: [Root ownership map, shared-hook constraints, review contracts, and verification guidance](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/AGENTS.md).

[^R22]: [Root scripts and package configuration](https://github.com/lumoralingo/lumoralingo/blob/1fe497ba85ef90d6c3323719314886b1f36a03e6/package.json).

[^E01]: [TanStack Query: Network Mode](https://tanstack.com/query/latest/docs/framework/react/guides/network-mode). Official documentation consulted October 3, 2026; verify details against the workspace-pinned version during implementation.

[^E02]: [RFC 9111: HTTP Caching](https://www.rfc-editor.org/rfc/rfc9111.html), especially sections 3, 4.3, 5.2.2.5, 5.2.2.7, and 6. Consulted October 3, 2026.

[^E03]: [MDN: Offline and background operation](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Offline_and_background_operation). Consulted October 3, 2026; browser-shell offline loading is separate from the domain-data work specified here.

[^E04]: [User-provided codebase-design skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/codebase-design/SKILL.md). Design guidance: small shared interfaces, real adapter seams, and tests through those interfaces; not a dependency to install in the product.
