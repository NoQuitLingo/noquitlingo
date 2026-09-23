# Client cache first-paint improvements

Status: Implemented and verified. Final client gates and real Electron/Android cache journeys passed.

Implementation refinement: upload completion refreshes the summary section as one
complete preview entity without refetching Continue. It no longer splices a
reading-only response into a separate screen-owned summary. This keeps one Query
owner and one validation lifetime instead of introducing fragment-cache semantics.

Runtime-driven refinements: real Electron exposed Query publication incorrectly
renewing an old entity's freshness; freshness now follows backend validation time.
Native tests exposed successful flights aborting queued generation reads, queue
handoff occurring after rendering publication, and late eligible reads being
ignored while validation was pending. These were corrected in the existing cache
owner/executor, with regression tests. No new storage owner, schema, budget,
TTL, or authentication lease was introduced.

## Decision

Keep the existing cache engine and storage adapters. Improve the path from an
admitted cached resource to visible, usable content, and consolidate screen-owned
read lifecycles behind the existing shared query module.

The first delivery covers Books and Home on Desktop/Web and Mobile. It is not a
rewrite of caching, authentication, app startup, or Desktop Local-Only storage.

## Goals and acceptance contract

1. Once matching, admitted book metadata is available, show its title and safe
   metadata actions without waiting for cover fetching or decoding.
2. Restore an explicitly selected Books page without first waiting for directory
   restoration. Collection controls may become available independently.
3. Reuse eligible Query snapshots during same-runtime Home navigation; do not
   recreate a separate screen-owned cache lifecycle.
4. Keep already admitted content mounted during ordinary refresh, cache repair,
   or temporary network failure.
5. Preserve immediate withdrawal on account retirement, denial, explicit hard
   clear, or confirmed resource replacement.
6. Measure user-visible readiness separately from cache-read completion and image
   readiness. Do not claim a device performance improvement from unit tests alone.

A never-cached resource still needs loading feedback. A process restart requires
asynchronous storage restoration; this plan does not promise cached content in
React's first commit. Neither situation should produce an unstructured blank
screen or hide available sections behind unrelated work.

## References and existing ownership

Read these before implementation:

- [Client Read Cache](../playbooks/client-read-cache.md)
- [Client Read Cache Architecture](2026-09-07-client-read-cache-architecture.md)
- [Cache Non-interference Audit](2026-09-14-cache-non-interference-audit.md)
- [Shared Hooks View Model](../playbooks/shared-hooks-view-model.md)
- [Mobile Architecture](../playbooks/mobile-architecture.md)
- [Application Performance Benchmarking](../playbooks/application-performance-benchmarking.md)
- [Frontend and Mobile Testing](../playbooks/frontend-mobile-testing.md)
- [Post-change Verification](../playbooks/post-change-verification.md)

`packages/shared/src/clientCache/` owns identity, policies, bounded restoration,
conditional validation, generations, and invalidation. `useClientReadQuery` and
`useClientReadInfiniteQuery` own live observations through React Query. Platform
adapters own atomic storage; platform views own rendering and artwork display.

Prior unresolved native-crash, failed-withdrawal/restart, and Reading acceptance
items remain open in the linked documents. This work does not close them.

## Review evidence and limits

| Finding                                                 | Current code                                                                                           | Consequence                                                                                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Web Books stages the whole shelf behind artwork         | `apps/web/src/views/sourceLibrary/SourceShelfEntrance.tsx`                                             | Cards are transparent and inert until visible covers settle/decode, or a two-second deadline expires.                                        |
| Mobile Books covers metadata as well as artwork         | `apps/mobile/src/features/sources/screens/SourceShelfItemCard.tsx`                                     | The full-card skeleton stays until native image display or terminal settlement; the card has no independent reveal deadline.                 |
| Books page restoration depends on directory publication | `packages/shared/src/hooks/useSourceLibraryReadModel.ts`                                               | Page reads are disabled until `selectedId` is derived from the directory, although both Books routes already supply `builtin:reading:local`. |
| Desktop/Web Home implements its own read lifecycle      | `apps/web/src/views/NavDashboard.tsx`, `apps/web/src/api/navDashboard.ts`                              | Remount begins with empty component state; cancellation, admission, denial, and refresh handling duplicate shared behavior.                  |
| Mobile Home waits for another scope lookup              | `apps/mobile/src/features/nav/queries.ts`, `apps/mobile/src/lib/useActiveMobilePersistenceScopeKey.ts` | Cache queries wait for a persistence-registry scope even though the cache already owns verified admission.                                   |
| Existing read timing is not first paint                 | `packages/shared/src/clientCache/diagnostics.ts`                                                       | The duration includes awaited background validation and cannot explain time to visible cached data.                                          |

These are code-level observations, supported by focused behavior tests. The exact
reported white-screen interval has not been reproduced on actual Desktop/Mobile
artifacts. Do not attribute a pre-route native/window blank frame to this cache
path without separate evidence.

## Non-goals and invariants

- No additional cache manager, JSON snapshot store, whole-query persister, cache
  daemon, or whole-library prefetch.
- No SQLite schema, IPC contract, storage executor, quota, or journal-mode changes
  in the initial delivery.
- No extension of authentication leases, freshness, display, or retention windows.
  Continue/Review previews remain short-lived; retained bytes are not necessarily
  eligible for a new view.
- No changes to business databases, bookmarks, outboxes, explicit downloads,
  reader resume selection, or live Study/Review preparation.
- No change to `refresh`, `repair`, hard-clear, or denial semantics. Today refresh
  retires detached JSON/Query snapshots; a subsequent cold read is permitted.
- Preserve backend/account scoping, runtime epochs including A-to-B-to-A,
  response-varying resource keys, pagination lineage, and durable generation CAS.
- Do not await optional cache commits before publication or delay the root screen
  until every cache or image is initialized.
- Do not remove the restore head start merely to shorten a timer. It is a race
  ceiling, not a mandatory delay when storage resolves sooner.

## Target module shape

```text
Domain resource: identity + safe projection + policy
                         |
Shared query/read model: admission + restore + refresh + withdrawal
                         |
Platform screen: independently render available sections
                         |
Cover view: placeholder + native decode/display + image-only reveal
```

The deep-module improvement is a smaller Interface for screens, not another layer
around each function. Callers should not need request counters, cache-denial refs,
admitted-domain sets, or `onCached`/final-result coordination.

Use the existing Query owner as the Seam for live data. Reuse the real Web/Desktop
and Mobile storage Adapters; test through the same read-model Interface consumers
use. Keep artwork readiness separate from data readiness.

For Home, add one shared `useNavigationReadModel` if needed to house the two
existing resource reads. Its Interface should follow `{ data, actions }`:

- `data`: independent Continue and source-summary sections, each with available
  value, initial-loading, refreshing, and failure information;
- `actions`: ordinary revalidation, explicit refresh/retry, and targeted section
  refresh where the existing upload workflow needs it.

Inject cache/request/locale and the existing optional QueryClient, plus the real
Desktop resource variations. Do not expose storage handles or invent a universal
screen-state framework. Reuse existing result types instead of maintaining a new
parallel result schema.

## Delivery sequence

### Phase 0 — Establish a reproducible entry baseline

Before changing behavior:

- Use isolated fixture profiles/accounts; do not clear personal app data.
- Exercise Books and Home through their supported navigation paths. Separate:
  same-runtime Query hit, retained-disk restart, genuinely uncached entry,
  stale-but-displayable restoration, and expired/invalidated restoration.
- Delay JSON validation and cover completion independently. Assert that a JSON
  hit is not mistaken for an artwork hit.
- Capture action-to-first-usable-metadata and action-to-illustrated-content as
  separate milestones. Keep the existing illustrated-ready milestone when
  comparing with `apps/web/benchmarks/client-cache-home.benchmark.ts`; do not
  redefine it midway through an A/B comparison.
- Record admission-to-first-snapshot and storage-open/read duration only as
  supporting attribution. Prefer a small test/benchmark probe over permanent
  production instrumentation. If production diagnostics must change, use bounded
  aggregate timings/outcomes without keys, account IDs, URLs, paths, or payloads.
- Observe requests and bytes for three seconds after readiness so earlier paint
  does not conceal increased background fan-out.

Deliverable: a runnable scenario, exact readiness definitions, and baseline
artifacts under `.local/`. Establish controlled behavioral assertions before
choosing any numeric performance budget.

### Phase 1 — Reveal Books metadata independently of artwork

Primary files:

- `apps/web/src/views/sourceLibrary/SourceShelfEntrance.tsx`
- `apps/web/src/views/sourceLibrary/sourceShelfEntrance.css`
- `apps/web/src/views/SourceLibraryView.tsx`
- `apps/mobile/src/features/sources/screens/SourceShelfItemCard.tsx`
- `apps/mobile/src/features/sources/screens/SourceShelfSkeleton.tsx`
- `apps/mobile/src/features/sources/screens/SourcesScreen.styles.ts`

Changes:

1. Update the maintained cache/mobile presentation contract before changing its
   implementation: an admitted metadata card is not gated by cover readiness.
2. Remove the Web whole-shelf cover-cohort gate, including its inert/transparent
   wrapper, observer, decode barrier, and deadline where no longer needed. Delete
   `SourceShelfEntrance` if it no longer earns its Interface; do not retain an
   empty compatibility wrapper.
3. Keep correctly sized cover placeholders and image-only fades. Missing artwork
   may use the existing generated cover; known artwork stays a cover placeholder
   until display or terminal settlement, not a premature generated fallback.
4. On Mobile, move the placeholder from the full card to its cover region. Titles
   and metadata become visible from admitted JSON, independently of `onDisplay`.
5. Preserve keyed image readiness and late-callback fences for recycled items and
   account changes. Keep list virtualization, row geometry, scroll restoration,
   theme support, and reduced-motion behavior.
6. Reveal existing safe metadata/detail actions only. Do not turn cached mode
   capabilities into permission to bypass authoritative open/learning checks.

Acceptance:

- With admitted JSON and a cover that never settles, title and safe action remain
  visible/usable; only the cover region is loading.
- A slow cover does not hide other cards or make the shelf inert.
- Warm re-entry, unchanged validation, and image-token refresh do not blank a
  visible title or replay a whole-card entrance.
- A recycled item never exposes the prior item's bitmap; late display callbacks
  cannot reveal the replacement.
- Genuine cold JSON entry retains the existing structured skeleton and chrome.

Replace tests that explicitly require full-card/cohort hiding with the new
contract. Retain their identity, native display, and accessibility coverage rather
than simply deleting those assertions.

### Phase 2 — Remove avoidable local-read dependencies

Primary files:

- `packages/shared/src/hooks/useSourceLibraryReadModel.ts`
- `apps/web/src/views/SourceLibraryView.tsx`
- `apps/mobile/src/features/sources/screens/BooksLibraryScreen.tsx`
- `apps/mobile/src/features/nav/queries.ts`
- `apps/mobile/src/features/nav/screens/NavScreen.tsx`

Books:

1. When `sourceId` is explicit, use it to start the head-page read alongside the
   directory/state reads. Preserve directory-based selection when it is absent.
2. Allow a matching admitted page's existing source metadata to render the shelf
   while directory controls are pending. Changing only request order is not
   enough if projection still maps exclusively over `directory.data`.
3. Merge matching directory metadata when available without replacing the mounted
   shelf. Pending directory information is unknown, not an empty collection list
   or permission to reset the selected collection.
4. Keep exact source/filter/locale identity, page lineage, and withdrawal rules.
   An explicit source must never silently display a fallback source under its
   label. Authoritative removal/denial still retires affected content.
5. Do not add speculative reads for every source or persist synthetic directory
   results. Only the explicitly selected page gains earlier admission.

Mobile Home:

1. Remove the persistence-registry scope dependency from cache-only Home queries;
   let the shared hook's admission snapshot own protected read eligibility.
2. Keep query identity and focus/refresh targeting consistent with the shared
   Home model introduced in Phase 3. Do not introduce a second query family for
   the same Home section during migration.
3. Keep `useActiveMobilePersistenceScopeKey` for unrelated durable-storage callers.
   Do not weaken its registry checks globally.

Acceptance:

- Hold directory restoration unresolved while a matching page restores: Books
  metadata is visible, with directory-dependent controls safely pending.
- Directory errors/denials, an unknown source, changing collections/locales, and
  delayed old responses cannot mislabel rows or invent an empty successful shelf.
- Null admission starts no protected reads; valid admission starts Home reads
  without an unrelated registry lookup; A-to-B-to-A retires prior results.
- Ordinary page/focus transitions and same-account verification do not publish a
  transient null scope or replace admitted content with loading.

### Phase 3 — Consolidate Home lifecycle ownership

Primary files:

- `packages/shared/src/hooks/useNavigationReadModel.ts` (proposed)
- `packages/shared/src/hooks/index.ts` and `packages/shared/src/index.ts` (exports)
- `apps/web/src/views/NavDashboard.tsx`
- `apps/web/src/api/navDashboard.ts`
- `apps/web/src/views/navDashboard/loadDashboardBootstrap.ts`
- `apps/mobile/src/features/nav/queries.ts`
- `apps/mobile/src/features/nav/screens/NavScreen.tsx`

Changes:

1. Compose existing `navigationContinueResource` and `navigationSummaryResource`
   through `useClientReadQuery`, with stable section query identities. Existing
   admission scope/epoch remains appended by the shared lifecycle.
2. Migrate both Home consumers. Desktop/Web passes its existing owned QueryClient;
   Mobile keeps its app QueryClient. Do not add a second client or persister.
3. Publish each section independently. Known empty data is success; an unresolved
   or expired preview is not evidence that the user has no history.
4. Preserve explicit refresh, ordinary focus revalidation, progress/mutation
   updates, denial retry behavior, and targeted Books refresh after upload.
   Audit both runtime invalidation and screen subscriptions to avoid introducing
   duplicate force-refresh/cancel cycles.
5. Keep Desktop audiobook route-origin normalization and local catalog enrichment
   platform-owned. The backend summary may paint while enrichment is pending.
   Preserve same-backend deduplication, origin routing, and current degraded/local
   availability behavior without persisting a device-merged summary.
6. Fence enrichment results by captured admission, not scope string alone. An old
   overlay cannot reappear after account retirement or revive denied remote data.
7. Delete superseded Home request counters, cancellation/admission/denial refs,
   loading state, and bootstrap orchestration once the new Interface owns them.
   Remove old helpers/exports only after checking remaining consumers.

Acceptance:

- An eligible existing Query snapshot is visible on Home remount without first
  resetting to a full-screen loading state.
- Disk restoration publishes before delayed validation. Fresh data updates in
  place; optional persistence does not block either publication.
- Source-summary can render while Continue is expired/pending, and vice versa.
- Desktop enrichment does not delay the backend summary or cross runtime epochs.
- Scope retirement, terminal denial, hard clear, and obsolete replies retain the
  existing withdrawal guarantees. Refresh/repair remain non-destructive to mounted
  admitted content.

Test through the new shared read-model Interface. Retire superseded lifecycle
unit tests only when equivalent observable coverage exists; retain platform tests
for rendering, navigation, and Desktop enrichment.

### Phase 4 — Qualify and stop unless evidence requires more

- Repeat the baseline scenarios with the same fixtures, cache profiles, build
  kind, milestones, and post-ready observation window.
- Verify actual Electron and native Mobile paths; browser IndexedDB and mocked
  Expo tests do not establish SQLite startup or native paint timing.
- If storage opening is still a measured critical-path cost, propose a separate
  bounded follow-up to open the existing adapter opportunistically after verified
  admission. Do not add global hydration or block routing on that work.
- Record remaining causes explicitly. Stop after the acceptance contract passes;
  do not expand this delivery into all cache consumers or storage internals.

## Verification matrix

| Scenario                                              | Required observation                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Never-cached page                                     | Stable shell and structured placeholders; safe recovery on failure.                         |
| Same-runtime warm navigation                          | Eligible metadata reuses Query state without a full-content reset.                          |
| Process restart, retained eligible JSON, slow network | Metadata restores before network validation.                                                |
| Cached JSON, uncached or indefinitely pending cover   | Text/actions visible; loading confined to cover geometry.                                   |
| Slow directory, eligible explicit Books page          | Matching page renders independently; controls do not invent directory state.                |
| Partial Home restoration                              | Each available section renders without waiting for the other.                               |
| Expired preview                                       | No expired restore or false empty state; eligible independent sections remain visible.      |
| Mounted content plus transient refresh/repair failure | Content, scroll position, and held covers remain admitted.                                  |
| Clear/denial/revision replacement/account A-to-B-to-A | Immediate appropriate withdrawal; late data/image/overlay callbacks rejected.               |
| Desktop local/remote audiobook enrichment             | Correct origin/deduplication; no critical-path enrichment barrier or cross-account overlay. |
| Reduced motion, dark/light themes, RTL                | No invisible resting state, broken placeholder geometry, or lost accessible actions.        |

Focused existing suites to extend/run during implementation:

```bash
pnpm --filter @lumoralingo/shared test src/hooks/useClientReadQuery.test.tsx src/hooks/useSourceLibraryReadModel.test.tsx src/clientCache/clientReadCache.test.ts src/clientCache/storageDeadline.test.ts
pnpm --filter @lumoralingo/web test:ui src/views/SourceLibraryView.behavior.test.tsx src/views/NavDashboard.behavior.test.tsx src/views/navDashboard/useDesktopNavigationSummary.behavior.test.tsx
pnpm --filter @lumoralingo/mobile test:jest --runTestsByPath src/features/sources/screens/SourceShelfItemCard.jest.test.tsx src/features/sources/screens/SourceShelfGrid.jest.test.tsx src/features/nav/NavScreen.motion.jest.test.tsx
```

Adjust the focused file list when replacing/deleting the entrance module, and add
shared navigation-model and Mobile Home composition coverage. Do not rely on tests
that mock away the lifecycle under review.

Final matching gates over the complete implementation range:

```bash
pnpm test:ci
pnpm --filter @lumoralingo/web test:e2e e2e/client-cache-home.spec.ts e2e/client-cache-library.spec.ts e2e/client-cache-first-paint.spec.ts --workers=1 --retries=0
pnpm test:desktop:smoke
pnpm test:desktop:e2e
pnpm --filter @lumoralingo/desktop test:e2e:cache
# Supply local test credentials/device through environment variables; see playbook.
pnpm --filter @lumoralingo/mobile test:e2e:cache
```

Run any additional gate required by newly touched runtime/storage areas. Use the
actual Desktop and Mobile entry journeys for visual/performance acceptance;
standard green gates do not substitute for these observations. Follow the device
playbooks: no reinstall/prebuild/data wipe just to run tests, and no automated
Android screenshots without explicit permission.

## Qualification evidence and limits

Final verification: `pnpm test:ci` passed all 16 tasks; browser cache E2E passed
all seven cases; Desktop smoke, standard runtime/Inspector E2E, and the new cache
E2E passed. The native package command passed on the physical phone; the same
native journey also passed on the emulator. No failing test was skipped. A Stats
retry fixture exposed a pre-existing race under parallel load: it now waits until
both initial detail queries have failed before asserting that retry replaces both.

- Controlled browser Books cases failed before implementation and passed after:
  metadata/actions no longer wait for directory or cover readiness.
- Real Electron uses production Web output, an isolated profile, real SQLite/IPC,
  an actual process restart and real elapsed cache aging. It verifies Home/Books
  before held responses, in-place validation, terminal withdrawal and a three-second
  no-retry-loop observation. This is not a packaged installer qualification.
- Native automation passed on the RMX3478 physical phone and an API 35 x86_64
  emulator using current Metro code, the real local account/backend and Expo
  SQLite. It verifies cold Books details while directory/covers are held, then
  retained Home/Books after process death with JSON/artwork still held, plus
  background/resume. Original phone accounts and the emulator's signed-out state
  were restored. No personal data wipe, learning mutation, or screenshot capture.
- Native retained-cache preparation is explicit: busy development-client cold
  writes can miss the existing optional I/O budget (recorded in the artifacts).
  Setup subsequently reads real resources through the cache owner and confirms
  exact durable rows, respecting repair cooldown when necessary. This proves
  eligible disk restoration, not guaranteed persistence after every cold fetch.
  Release-device cold-publication profiling remains a follow-up before any budget
  or SQL optimization; no timeout was increased to make this gate pass.
- The emulator initially had an incompatible ARM64 cached APK. After the user's
  Android-command authorization, an x86_64 debug APK was built and installed
  without wiping data. No native source or dependency changes were needed.
- Evidence is under `.local/cache-first-paint/`: browser baseline/final results,
  `desktop-e2e.json`, `native/report.json`, `native-emulator/report.json`, and
  gate logs. Credentials, account restoration records and native trees are not
  committed. Native debug observations are not release performance measurements.
- Pre-route Electron window/native splash blank frames remain outside this
  cache-path qualification; do not present these changes as a startup-shell fix.

## Completion criteria

- Phases 1–3 satisfy the matrix through the intended module Interfaces and actual
  consumer screens; platform qualification is documented separately.
- No new cache/persistence owner, relaxed lifetime, or weakened withdrawal fence.
- Removed lifecycle code is actually deleted, not left behind a second path.
- Maintained playbooks describe the final ownership and reveal contract.
- Before/after evidence distinguishes first usable metadata from artwork completion
  and labels dev/browser diagnostics versus native/packaged qualification.
- Any unresolved runtime reproduction or acceptance failure is reported as open,
  not hidden by passing unit tests or a changed definition of readiness.
