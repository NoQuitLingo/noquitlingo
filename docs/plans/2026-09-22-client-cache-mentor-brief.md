# Desktop and Mobile Cache: External Mentor Brief

**Purpose:** Give an external technical mentor enough context to critique our cache design, remaining limitations, and next steps without accessing the repository.

**Implementation being reviewed:** commit `6d3b25ad`, `refactor(cache): publish Home and Books metadata before artwork`.

**What we want from you:** Challenge our assumptions and evidence, then recommend the smallest maintainable improvement. We value deep modules—small interfaces that hide substantial, coherent implementation complexity—but do not want another cache framework or a broad rewrite without evidence.

This document is self-contained. Repository paths at the end are optional navigation aids, not required reading. It contains no credentials or personal learning content.

## 1. Executive summary

We build an English-learning application with Web, Electron Desktop, and React Native Mobile clients. A user reported an initial white/loading page before content appeared, despite our “local-first” cache feature.

We found two distinct problem classes:

1. **Available content was unnecessarily hidden or delayed by screen orchestration.** Books metadata waited for covers or directory metadata; Home duplicated cache lifecycle logic across platforms.
2. **Native storage lifecycle behavior could prevent persistence or discard a usable restoration.** Fast network completion could cancel a queued generation read needed for persistence. Queue handoff occurred after result publication, allowing rendering to delay the next native operation. A late disk result was discarded even while the network was still pending.

We corrected those problems using the existing cache owner and query system. Controlled browser tests and actual Electron/Android journeys now pass.

**However, this does not mean every first visit reliably populates the cache.** In the final Android development-client runs, some expected SQLite rows were absent after the cold journey. Explicit subsequent cache-owner reads populated them, and then process-restart restoration passed with network responses blocked.

The central question for the mentor is therefore:

> Is our best-effort read-cache contract appropriate for the experience we call “local-first”? If not, what is the smallest change that improves cold-visit durability and subsequent entry without blocking rendering, weakening safety, or introducing another state owner?

We also have not established whether the user's original blank interval occurs before the application route mounts. Native splash/window startup needs separate attribution.

## 2. Product and technical context

### Application shape

- **Backend:** FastAPI; PostgreSQL in production.
- **Web:** React SPA built with Vite.
- **Desktop:** Electron hosts the Web UI. A Python sidecar can provide a local backend/business database, but the client read cache is separate and works without starting that sidecar.
- **Mobile:** Expo SDK 57 / React Native, using Expo SQLite for disposable JSON caches and private files for media.
- **Shared client logic:** TypeScript packages with TanStack React Query and cross-platform hooks.
- **Accounts:** Multiple saved accounts/backends are supported. Switching accounts is a runtime ownership change, not merely replacing an HTTP token.

### Screens changed in this delivery

**Home** has two independent server projections:

- **Continue:** recent/resumable learning items, including progress hints.
- **Source summary:** counts and a small set of previews for Books, Audiobooks, Podcasts, and visual reading.

**Books** is a paginated library of EPUB/PDF-related items. It reads:

- A directory containing source membership and collection/filter metadata.
- The selected source's item page, including safe source and card metadata.
- A separate short-lived user-state/classification hint.
- Cover images through an independent media lifecycle.

The Books route already knows its source identity. It need not discover that identity from the directory before reading the first page. The normal page size is 36; only the first three pages of an eligible query family are persistable.

The backend endpoints relevant here are conceptually:

```text
GET /api/content/continue
GET /api/content/source-summary
GET /api/content/local-source-library   # directory or bounded item page
GET /api/content/asset                  # separate artwork/resource path
```

## 3. What “cache” means—and does not mean

This feature is a **rebuildable client read optimization**, not the authoritative business database and not an offline mutation system.

It is separate from:

- Learning progress/bookmarks and pending synchronization outboxes.
- Explicit downloads, full documents, and audio playback caches.
- The Desktop Local-Only business database.
- Authoritative preparation/permission checks for entering learning activities.

A cache clear must not delete those records. Displaying a cached card does not authorize a learning mutation or bypass a live capability/access check.

This distinction is important: our implementation currently offers **best-effort persistence plus safe restoration of eligible retained data**, rather than a guarantee that every successful online visit makes the next visit offline-ready.

## 4. Current ownership and module boundaries

```text
Web/Desktop screen                    Native screen
        |                                  |
        +------- shared read-model hooks --+
                            |
                  Existing React Query client
                  owns live observed snapshots
                            |
                       ClientReadCache
             identity, restore/validation race,
             coalescing, age, cancellation,
             invalidation and optional persistence
                       /             \
          Platform storage          Authenticated API
          atomic operations         safe domain projection
                 |
      Web: IndexedDB
      Desktop: Electron-main SQLite via trusted IPC
      Mobile: Expo SQLite via serialized native executor

Artwork: separate scoped media cache + platform image display lifecycle
```

There is one client-cache runtime owner per application runtime. React Query is the live snapshot owner; durable storage is the retained read-data owner. Screens should not maintain a third copy with their own request-version counters and persistence lifecycle.

The shared Home interface is essentially:

```ts
useNavigationReadModel({ cache, request, locale, queryClient? }) => ({
  data: {
    continued: { value, isLoading, isRefreshing, error, cacheResult },
    summary:   { value, isLoading, isRefreshing, error, cacheResult },
  },
  actions: {
    revalidate,       // ordinary focus/reconnect validation; respects denial
    refresh,          // explicit user refresh/retry
    refreshContinue,
    refreshSummary,
  },
});
```

This is a domain composition of existing hooks, not a new persistence layer or a universal screen-state framework.

Desktop-specific local audiobook enrichment stays on Desktop. It may augment an already visible remote summary, preserves local/remote routing and deduplication, and is never persisted as a merged backend entity. It is fenced by the initiating account runtime.

## 5. Identity, safety, and lifetime rules

These mechanisms solve different problems and should not be conflated:

| Mechanism            | Meaning                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Scope                | Normalized backend deployment identity plus authenticated account identity; Desktop Local-Only uses its stable profile identity.        |
| Resource key         | Domain, representation version, stable resource ID, and all response-varying parameters such as locale, filter, page size and revision. |
| Runtime epoch        | Changes across account/runtime transitions. A-to-B-to-A is not the original A runtime, even if its scope string matches again.          |
| Durable generation   | Storage-side invalidation version used for compare-and-swap publication. An old response must not write back after a clear or refresh.  |
| Page-family revision | Keeps a persisted head and subsequent pages consistent when list membership changes.                                                    |

Credentials, signed URLs, arbitrary backend errors, and raw provider payloads are not acceptable cache identities or durable card data. Resource builders project and validate explicit safe shapes.

### Relevant policy values

A record's validation time—not its most recent display/access time—starts these windows:

| Projection                                      | Fresh: normally no validation needed | Eligible to initialize a new view | Physically retainable |
| ----------------------------------------------- | -----------------------------------: | --------------------------------: | --------------------: |
| Home source summary / Books navigation metadata |                             1 minute |                             1 day |                7 days |
| Continue / user-state previews                  |                            5 seconds |                        15 minutes |                 1 day |

“Retained” does not imply “currently displayable.” An old row may remain on disk but be ineligible to initialize a new view.

Protected display also requires authentication admission. First sign-in requires online verification. A previously verified account/backend can restore protected display within its existing 24-hour authentication lease, subject to matching identity. Cache hits never renew that lease.

Already admitted, mounted same-identity content is not removed merely because an age timer passes or an ordinary refresh fails. A new/detached view must pass restoration eligibility again. Account retirement, hard clear, terminal denial, and confirmed replacement still withdraw affected content.

## 6. Read, persistence, and native scheduling behavior

### Read path

1. Start a scoped storage read with a short **100 ms head start** over network work. This is a race ceiling, not a mandatory delay when storage responds quickly.
2. If fresh eligible data arrives before network work is needed, publish it and normally skip the fetch.
3. If stale but display-eligible data arrives, publish it and validate in the background.
4. Once the head start expires, network and remaining storage work can overlap.
5. Publish a valid, current-runtime network result without waiting for its optional disk commit.
6. Persist only with the initiating runtime and a valid storage generation. A missing generation snapshot means persistence can be skipped.

The storage read is not simply a payload lookup. It also establishes the generation required for safe publication; a page-head read may reserve a page revision. SQLite reads can update access metadata and use short transactions.

### There are two scheduling layers

| Layer                             | Current behavior                                                                                                                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cache-level optional storage work | Default two-second queued/execution wait budget; at most eight still-running operations and 64 queued operations per executor. A timed-out native operation still occupies its slot until it actually settles.                            |
| Mobile database executor          | One active operation per database path; bounded queue with admission timeout/cancellation. Once native execution starts, the executor retains ownership until actual completion rather than releasing the connection on a caller timeout. |

Mobile serializes initialization, pragmas, SQL transactions, and close through that same database executor. It survives Fast Refresh because Expo can reuse a native connection across JavaScript owners.

At the logical cache-owner level, there are also caps of 64 read flights and four concurrent network fetches. Equal resource reads share a flight. These are separate limits from SQL concurrency.

Journal mode is selected conservatively from the actual native SQLite version: supported fixed versions use WAL/NORMAL; older or unrecognized engines use DELETE/FULL. We did not change that policy or establish it as the cause of the observed misses.

### What the two-second budget does not mean

It is not:

- A two-second minimum loading screen.
- Permission to overlap native transactions or close a still-busy database.
- An extension or expiration of the content/authentication lease.
- A guarantee that every optional write completes within two seconds.

After the refactor, an **already-started** read that finishes after the caller's wait budget may still publish eligible data while network validation is pending. It rechecks identity, age, runtime and withdrawal. It cannot replace a completed network result. Work that expired before starting does not gain permission to run later.

This late-display path is **not a durability retry mechanism**. If the original generation snapshot wait failed, the associated optional persistence path may still have been skipped.

### Failure and repair semantics

- A write definitely cancelled/expired before starting can be skipped without treating the entire scope as corrupted.
- An uncertain optional commit failure can quarantine that scope's disposable JSON restoration/writes and trigger a silent generation-fenced repair. The cleanup can affect other cached JSON in the scope, not just the failed resource.
- Repair attempts are coalesced and have a 30-second retry cooldown. That is not a fixed sleep after every read, nor a guarantee of recovery exactly 30 seconds later; subsequent activity may trigger another eligible attempt.
- Repair must not blank already mounted content, clear mounted covers, or create a refetch loop.
- Failed explicit clears and access denials are stricter: storage stays blocked until the required authoritative cleanup succeeds. Repair cannot silently weaken their meaning.

These safety/recovery rules can reduce the amount of reusable cache after a busy startup. The trade-off deserves review; we have not established the optimal policy through production measurements.

## 7. What was wrong, and what changed

| Before                                                                                                                                                         | Change                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web Books made the whole shelf transparent/inert until a visible cover cohort settled or a two-second ceiling expired.                                         | Removed the whole-shelf gate. Metadata and safe detail actions are usable independently; image placeholders/fades remain.                                                                                        |
| Mobile Books kept a skeleton over the entire card until native image display.                                                                                  | Restricted the image-loading overlay to the cover. Titles/status/actions remain visible from admitted metadata. Recycled-image identity guards remain.                                                           |
| Books waited for directory publication before starting/projecting the explicitly selected page.                                                                | Start that page alongside directory/state reads. Matching page metadata can render first; collection controls remain unknown/pending until the directory arrives. Authoritative directory membership still wins. |
| Web/Desktop Home owned duplicate cancellation, admission, cached/final response, and loading state. Mobile also waited on a separate persistence-scope lookup. | Both use the shared Home read model and existing Query owner. Sections render independently; unnecessary duplicate lifecycle ownership was removed.                                                              |
| Republishing cached data into Query could make an old entity appear freshly validated, especially after validation was cancelled on unmount.                   | Query freshness follows the entity's validation timestamp, not the latest snapshot publication time.                                                                                                             |
| Successful completion could abort a still-queued storage snapshot needed for the background commit's generation.                                               | Successful settlement is distinguished from cancellation. Independent write/account/clear fences remain.                                                                                                         |
| Executor slots were handed to the next queued operation after publishing the previous result.                                                                  | Release/admit the next operation before result publication, so synchronous rendering triggered by that publication does not strand queued native work.                                                           |
| A late native snapshot was discarded after the optional wait budget even if network validation was still pending.                                              | Accept a still-eligible late snapshot under the existing safety checks; never overwrite completed network data.                                                                                                  |

We did **not** add a new cache manager, screen snapshot store, whole-query persister, whole-library prefetch, or another QueryClient. No cache schema, capacity, lifetime, authentication lease, journal policy, or timeout value was increased for this delivery.

## 8. Evidence: what was actually tested

### Automated checks that passed

- Complete client gate: all 16 configured tasks passed, covering the relevant tests/static checks.
- Browser cache E2E: seven cases passed. Controlled first-paint cases failed before the UI refactor and passed afterward.
- Desktop smoke and standard runtime/Inspector E2Es passed.
- Dedicated real Electron cache E2E passed using production Web output and main-process SQLite.
- Native cache E2E passed on a physical ARM64 Android phone and an API 35 x86_64 emulator, using current Metro code, a real local test account/backend, and Expo SQLite.
- Focused regressions cover queued persistence after network success; late restoration; clear/account/expiry/newer-network rejection; stale Query remounts; and native queue handoff order.

### Electron journey

The automation used an isolated profile and controlled API fixtures, not the real-account backend. It checked:

1. Cold Books metadata and detail actions with directory/artwork held.
2. Actual SQLite publication through production IPC.
3. A real process close/relaunch after real elapsed cache aging.
4. Home/Books restoration while validation/artwork remained held.
5. Updated network metadata, terminal withdrawal, and a three-second observation without denial retry loops.

This was real Electron with production Web assets, **not a packaged installer/release-channel qualification**.

### Native journey and its important boundary

The Android test used a test-owned loopback forwarding origin/profile for the real local account. Responses came from the actual backend; the proxy held selected responses but did not replace their payloads.

It exercised real UI navigation and Books details while directory and cover responses were held. It then recorded whether the expected rows existed after the cold journey.

**Observed checkpoints from the final successful runs:**

| Checkpoint                                                | Continue | Home summary | Books head page |
| --------------------------------------------------------- | -------- | ------------ | --------------- |
| Physical phone, after cold journey                        | Present  | Absent       | Absent          |
| Emulator, after cold journey                              | Absent   | Absent       | Absent          |
| Both devices, after explicit retained-fixture preparation | Present  | Present      | Present         |

These booleans establish presence/absence at the checkpoint. They do **not** establish the exact disposition of each earlier commit: a row might have been skipped, failed publication, or been removed by recovery. We do not have per-phase production attribution or failure-rate statistics from these two runs.

For the retained-cache scenario, preparation deliberately read the real resources through the real cache owner, allowed the existing repair cooldown when necessary, and confirmed exact SQLite entities. It did not insert fabricated rows or change timestamps/leases. The test then aged entries for roughly 61 seconds, killed/restarted the app, and verified:

- Continue and Home collection metadata before held validation responses.
- Books metadata and detail actions before held JSON/artwork responses.
- Usable details after background/resume.

Original account state was restored. No business-data wipe, learning-state mutation, or screenshot capture was used.

**Acceptance gap to discuss:** initial automation expected cold visits alone to establish the durable fixture and failed. The final test separates cold metadata/action behavior from explicit retained-cache preparation because persistence is currently best-effort. The passing restart test therefore must not be presented as proof of the stronger, still-unproven cold-durability expectation.

## 9. Remaining limitations and uncertainties

### A. Cold-visit durability remains best-effort

A successful online screen does not prove that its next process will have usable retained data. This is a real observed limitation. Changing the presentation layer does not fully solve it.

If persistence misses its budget or recovery removes rows, a later online visit may fetch again. A later offline visit cannot restore data that is absent. A retained row can also legitimately be unusable because its display/authentication eligibility expired.

### B. The original blank interval is not fully attributed

There are several separate milestones:

```text
OS starts app/window
  -> shell/splash visible
  -> JavaScript/bootstrap ready
  -> authentication admission ready
  -> route mounted
  -> first usable metadata visible
  -> artwork displayed
```

We improved the path to usable content in the affected mounted screens. We have not shown that every reported white frame belongs to that path. Window background, splash transitions, JavaScript startup, route loading, and authentication bootstrap remain separate investigation targets.

### C. Native measurements are from development clients

Metro/debug initialization and instrumentation can affect scheduling. Their contribution to the observed storage failures has not been quantified. Passing a development-client behavior test is not a release-build latency result; conversely, we cannot dismiss observed failures as “debug-only” without measuring a release build.

There is no established p50/p95 startup improvement, durable-publication success rate, battery impact, or release-device performance budget from this work. No new iOS cache E2E or macOS/Linux packaged Desktop qualification was performed.

### D. Scope is Home and Books, not complete offline-first learning

Other content consumers, downloads, playback, Reading progress, and live learning preparation retain their own contracts. Historical acceptance gaps in those areas were not closed by these tests. The shared lifecycle fixes can affect other cache consumers, but that does not establish end-to-end offline support for those domains.

### E. Current diagnostics are insufficient for precise attribution

Existing cache read-duration counters can include background validation. They are not measurements of first visible metadata. Aggregate storage-failure counters also do not distinguish every queue, execution, cancellation, commit, or repair outcome.

## 10. Constraints on a good next step

Please preserve these unless explicitly recommending and justifying a product-contract change:

1. Network data must not wait for an optional durable cache write before it can render.
2. Metadata readiness must remain independent of artwork readiness.
3. Do not expose stale account data, accept A-to-B-to-A callbacks, or renew authentication/content eligibility on a cache hit.
4. Hard clear, terminal denial, confirmed replacement, and generation/page revision fences remain authoritative.
5. Never release/overlap a native transaction merely because a JavaScript wait timed out.
6. No unbounded retry queue, whole-library hydration, or silent background request amplification.
7. No clearing personal business data to repair a disposable cache.
8. Keep domain-specific rules in domain resources/read models, and cross-cutting cache correctness in the shared owner.
9. Prefer deleting duplicated ownership to adding wrappers around every function.
10. Do not claim full first-launch durability or production performance from prepared-cache E2Es.

## 11. Candidate investigations—not implementation commitments

| Candidate                                                   | Why it might help                                                                                  | What must be established first                                                                                                                     |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release-build phase/outcome measurement                     | Separates actual device I/O, queue delay, JS work, and presentation barriers.                      | Use comparable cold, warm, restart and outage profiles; distinguish seeded from naturally populated caches.                                        |
| Opportunistic adapter opening after verified admission      | May overlap database initialization with unrelated startup work without blocking routes.           | Show that open/schema initialization is material on the critical path. Avoid whole-cache hydration or an auth/startup dependency cycle.            |
| Revisit optional write scheduling and repair granularity    | May improve persistence under a startup burst without delaying display.                            | Determine which operations are not started, uncertain, obsolete, or later removed. Preserve generation safety and bounded outstanding native work. |
| Narrow SQL/bridge-round-trip optimization                   | Could reduce contention if short transactions spend substantial time crossing the native boundary. | Measure statements, transaction duration, journal behavior and payload size before changing serialization or SQL.                                  |
| Shell/splash/route-loading improvement                      | Addresses a genuinely pre-route blank frame that caching cannot fix.                               | Attribute the blank interval to the startup timeline rather than inferring it from a slow cache read.                                              |
| Explicit product durability objective for selected metadata | Clarifies whether “local-first” implies reliable next-launch access after an online visit.         | Decide the user promise and acceptable failure/recovery behavior before introducing durable task scheduling or stronger persistence machinery.     |

These are alternatives to evaluate, not a proposal to implement all of them.

## 12. Questions for the mentor

1. **Product contract:** Is “best-effort read cache” sufficient here, or does the local-first label imply a stronger guarantee after an online visit? What measurable acceptance criterion would you choose?
2. **Deep-module boundary:** Does the existing split—domain resources, Query live ownership, shared cache correctness, atomic adapters, platform presentation—hide the right complexity? Where is ownership still duplicated or an interface leaking implementation details?
3. **Deadline semantics:** Are UI waiting, queued native admission, and optional commit completion sufficiently distinct? Would you change their policies or observability before changing any timeout value?
4. **Persistence and repair:** Is whole-scope disposable JSON quarantine/repair a reasonable conservative response to uncertain writes, or too costly for ordinary startup contention? How would you narrow it without allowing stale writes after clear/account changes?
5. **Late completion:** What additional adversarial cases would you require for accepting late disk display and keeping generation reads alive after network success? Which ordering or cancellation risks should we scrutinize?
6. **Evidence:** Is the explicit retained-fixture E2E a sound restoration test while cold-durability remains a separately exposed gap? What additional test should block release if we strengthen the product promise?
7. **Prioritization:** Which one follow-up would you do first, and what observation would make you choose a different one? Which tempting abstraction would you explicitly avoid?
8. **Maintenance:** How can we make failures attributable without turning each screen into a cache coordinator or adding a permanent high-volume telemetry system?

### Requested shape of your advice

Please return:

- A short diagnosis separating facts, hypotheses, and missing evidence.
- The most important risk in the current design or qualification claims.
- One recommended next step with its smallest useful experiment/change.
- The module/interface that should own it, and what it should hide from callers.
- Concrete success criteria and safety regressions to test.
- What you would deliberately leave unchanged.

We would particularly value disagreement with our framing rather than an automatic endorsement of the refactor.

## 13. Suggested evidence collection for the next experiment

Use a release Android build and production Desktop artifact, with repeated runs rather than a single elapsed-time number. Separate:

- Never-cached first entry.
- Same-runtime navigation with a Query snapshot.
- Process restart after **natural** cache population.
- Process restart after **explicitly prepared** retained data.
- Stale-but-displayable, expired, offline, storage failure, and account/denial cases.

Measure startup and route milestones separately. For storage, record bounded phase/outcome aggregates: open/init, queue admission, native execution, restoration publication, commit outcome, and repair outcome. Distinguish never-started work, cancellation, deadline expiration, obsolete generation, rejected payload, stored payload, and later removal where possible.

Report first usable metadata separately from illustrated content and durable-publication success. Observe post-ready requests/work too; an earlier screen is not an improvement if it hides excessive background work.

Keep instrumentation bounded and avoid account IDs, resource keys, URLs, tokens, paths, backend messages, or learning payloads. Current evidence does not justify an arbitrary numeric latency target or a global timeout increase.

## 14. Optional repository map

For follow-up questions to the project owner, these are the relevant owners:

| Concern                                         | Location                                                         |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| Read race, persistence, admission/clear fences  | `packages/shared/src/clientCache/clientReadCache.ts`             |
| Bounded queue/deadline and native handoff       | `packages/shared/src/clientCache/storageDeadline.ts`             |
| Atomic JSON schema/generations/page publication | `packages/shared/src/clientCache/sqliteStorage.ts`               |
| Fresh/display/retention policies                | `packages/shared/src/clientCache/policies.ts`                    |
| Query observation/freshness                     | `packages/shared/src/hooks/useClientReadQuery.ts`                |
| Home composition                                | `packages/shared/src/hooks/useNavigationReadModel.ts`            |
| Books directory/page/state composition          | `packages/shared/src/hooks/useSourceLibraryReadModel.ts`         |
| Mobile SQL executor/initialization              | `apps/mobile/src/lib/mobileCacheDatabase.ts`                     |
| Mobile runtime/storage binding                  | `apps/mobile/src/lib/mobileClientCache.ts`                       |
| Desktop-only Home enrichment                    | `apps/web/src/views/navDashboard/useDesktopNavigationSummary.ts` |
| Real Electron cache journey                     | `apps/desktop/scripts/client-cache-first-paint.e2e.mjs`          |
| Real-account Android cache journey              | `apps/mobile/scripts/cache-first-paint.e2e.mjs`                  |

The earlier delivery plan and operational playbooks remain inside the repository. Everything needed for this mentor discussion has been restated above; the mentor does not need those documents or the private test artifacts.
